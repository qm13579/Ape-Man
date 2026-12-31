import { ACTION_MAP, SEASON_ICONS, getTerrain } from "../game/config";
import { aliveMembers, hasTech } from "../game/state";
import type { GameState, Member } from "../game/types";

/** 竖屏场景的逻辑宽度：画布越窄缩放越大，人物在手机上也清晰可见 */
const LW = 560;

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  grav: number;
  kind: "circle" | "rect" | "flake";
}

interface Hit {
  id: number;
  x: number;
  w: number;
  top: number;
  bottom: number;
}

export type SceneFx = "fire" | "rain" | "plague" | "beast" | "good" | "era" | "ice" | "pray" | "tech";

type RGB = [number, number, number];
function hexToRgb(hex: string): RGB {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(a: string, b: string, t: number): string {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  const c = A.map((v, i) => Math.round(v + (B[i] - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
function rnd(a: number, b: number): number {
  return a + Math.random() * (b - a);
}

export class Scene {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private state: GameState | null = null;
  private selectedId: number | null = null;
  private hits: Hit[] = [];
  private particles: Particle[] = [];
  private t = 0;
  private last = 0;
  private raf = 0;
  private cw = 0;
  private ch = 0;
  private lh = 320;
  private dpr = 1;
  private fireAcc = 0;
  private snowAcc = 0;
  private rainLeft = 0;
  private compact = false;
  private ro: ResizeObserver | null = null;
  public onSelect: ((id: number) => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D not supported");
    this.ctx = ctx;
    this.resize();
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(canvas.parentElement ?? canvas);
    }
    window.addEventListener("resize", this.onResize);
    canvas.addEventListener("click", this.onClick);
    canvas.addEventListener("mousemove", this.onMove);
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    window.removeEventListener("resize", this.onResize);
    this.canvas.removeEventListener("click", this.onClick);
    this.canvas.removeEventListener("mousemove", this.onMove);
    this.ro?.disconnect();
  }

  setState(state: GameState): void {
    this.state = state;
    if (this.hits.every((h) => h.id !== this.selectedId)) this.selectedId = null;
  }

  setSelected(id: number | null): void {
    this.selectedId = id;
  }

  /** 展开部落成员面板时压缩场景高度，给分配行动留出首屏空间 */
  setCompact(on: boolean): void {
    if (this.compact === on) return;
    this.compact = on;
    this.resize();
  }

  private onResize = (): void => {
    this.resize();
  };

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(200, Math.round(rect.width || this.canvas.parentElement?.clientWidth || 340));
    // 竖屏场景：宽高比约 4:3，桌面端封顶 400，手机端约等于 宽×0.74（留出前后两排族人的空间）
    // 成员面板展开时进入紧凑模式（宽×0.44），避免首屏被场景占满
    const ch = this.compact
      ? Math.round(Math.min(230, Math.max(132, w * 0.41)))
      : Math.round(Math.min(400, Math.max(170, w * 0.74)));
    if (w === this.cw && ch === this.ch) {
      this.dpr = Math.min(2, window.devicePixelRatio || 1);
      return;
    }
    this.cw = w;
    this.ch = ch;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(ch * this.dpr);
    this.canvas.style.height = `${ch}px`;
    this.lh = (LW * ch) / w;
  }

  private toLogical(ev: MouseEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: ((ev.clientX - rect.left) / rect.width) * LW,
      y: ((ev.clientY - rect.top) / rect.height) * this.lh,
    };
  }

  private onClick = (ev: MouseEvent): void => {
    if (!this.state) return;
    const { x, y } = this.toLogical(ev);
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const h = this.hits[i];
      if (Math.abs(x - h.x) <= h.w / 2 && y >= h.top && y <= h.bottom) {
        this.selectedId = h.id;
        this.onSelect?.(h.id);
        return;
      }
    }
  };

  private onMove = (ev: MouseEvent): void => {
    if (!this.state) return;
    const { x, y } = this.toLogical(ev);
    const over = this.hits.some((h) => Math.abs(x - h.x) <= h.w / 2 && y >= h.top && y <= h.bottom);
    this.canvas.style.cursor = over ? "pointer" : "default";
  };

  /** 触发事件粒子效果（仅表现层，不参与结算） */
  fx(kind: SceneFx): void {
    const { lw, lh } = this.dims();
    const groundY = lh - 46;
    switch (kind) {
      case "fire":
        this.burst(lw * 0.5, groundY - 60, 34, ["#ff9f43", "#ff6b35", "#ffd166"], 95, 110, 1.2);
        break;
      case "rain":
        this.rainLeft = 3.2;
        break;
      case "plague":
        this.burst(lw * 0.45, groundY - 80, 30, ["#8fd694", "#b7e4c7", "#6fbf73"], 45, 80, 2.2);
        break;
      case "beast":
        this.burst(lw * 0.62, groundY - 60, 28, ["#e63946", "#ff7b54", "#ffb703"], 80, 110, 1.0);
        break;
      case "good":
        this.burst(lw * 0.45, groundY - 90, 36, ["#ffd166", "#f4a261", "#ffe8a3"], 42, 65, 2.4);
        break;
      case "era":
        this.burst(lw * 0.5, groundY - 110, 60, ["#ffd166", "#74c0fc", "#b197fc", "#8ce99a", "#ffa8a8"], 95, 75, 2.0);
        break;
      case "ice":
        this.snowAcc += 40;
        this.burst(lw * 0.5, groundY - 100, 24, ["#ffffff", "#d0ebff", "#a5d8ff"], 60, 50, 1.6);
        break;
      case "pray":
        this.burst(lw * 0.5, groundY - 40, 40, ["#ffd166", "#ffe8a3", "#fff3bf"], 36, 130, 2.2);
        break;
      case "tech":
        this.burst(lw * 0.5, groundY - 80, 30, ["#ffe066", "#74c0fc", "#e599f7"], 55, 70, 1.6);
        break;
    }
  }

  private dims(): { lw: number; lh: number } {
    return { lw: LW, lh: this.lh };
  }

  private burst(x: number, y: number, n: number, colors: string[], spread: number, up: number, life: number): void {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, Math.PI * 2);
      const sp = rnd(0.2, 1) * spread;
      this.particles.push({
        x: x + rnd(-16, 16),
        y: y + rnd(-12, 12),
        vx: Math.cos(a) * sp,
        vy: -Math.abs(Math.sin(a) * 0.5 + 0.5) * up + rnd(-10, 10),
        life: rnd(0.5, 1) * life,
        max: life,
        size: rnd(2, 4.4),
        color: colors[Math.floor(Math.random() * colors.length)],
        grav: rnd(40, 120),
        kind: Math.random() < 0.35 ? "rect" : "circle",
      });
    }
  }

  private loop = (now: number): void => {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.t += dt;
    this.update(dt);
    this.render();
    this.raf = requestAnimationFrame(this.loop);
  };

  private update(dt: number): void {
    const { lw, lh } = this.dims();
    const st = this.state;
    // 持续发射器
    if (st) {
      const terrain = getTerrain(st.terrainId);
      const cold = (st.iceAgeLeft > 0 && !terrain.coldImmune) || st.season === 3;
      if (cold && this.snowAcc < 260) this.snowAcc += dt * (st.iceAgeLeft > 0 && !terrain.coldImmune ? 26 : 12);
      while (this.snowAcc >= 1) {
        this.snowAcc -= 1;
        this.particles.push({
          x: rnd(0, lw),
          y: rnd(-20, lh * 0.3),
          vx: rnd(-14, 10),
          vy: rnd(26, 56),
          life: rnd(4, 8),
          max: 8,
          size: rnd(1.6, 3.4),
          color: "#ffffff",
          grav: 0,
          kind: "flake",
        });
      }
      if (hasTech(st, "fire")) {
        this.fireAcc += dt * 34;
        const fx = lw - 112;
        const fy = lh - 52;
        while (this.fireAcc >= 1) {
          this.fireAcc -= 1;
          this.particles.push({
            x: fx + rnd(-8, 8),
            y: fy + rnd(-4, 2),
            vx: rnd(-10, 10),
            vy: rnd(-70, -40),
            life: rnd(0.45, 0.9),
            max: 0.9,
            size: rnd(3, 6.5),
            color: ["#ffb703", "#fb8500", "#ff7b00", "#ffd166"][Math.floor(Math.random() * 4)],
            grav: -20,
            kind: "circle",
          });
        }
        if (Math.random() < dt * 5) {
          this.particles.push({
            x: fx + rnd(-4, 4), y: fy - 30, vx: rnd(-6, 6), vy: rnd(-28, -16),
            life: 1.8, max: 1.8, size: rnd(5, 9), color: "rgba(200,200,205,0.5)", grav: -6, kind: "circle",
          });
        }
      }
      if (this.rainLeft > 0) {
        this.rainLeft -= dt;
        let count = dt * 90;
        while (count >= 1) {
          count -= 1;
          this.particles.push({
            x: rnd(0, lw + 80), y: rnd(-20, lh * 0.4), vx: -120, vy: rnd(300, 420),
            life: 0.8, max: 0.8, size: rnd(1.2, 2), color: "rgba(190,225,255,0.75)", grav: 0, kind: "rect",
          });
        }
      }
    }
    for (const p of this.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += p.grav * dt;
      p.life -= dt;
    }
    if (this.particles.length > 900) this.particles.splice(0, this.particles.length - 900);
    this.particles = this.particles.filter((p) => p.life > 0);
  }

  /* ---------------------------- 渲染 ---------------------------- */

  private render(): void {
    const ctx = this.ctx;
    const { lw, lh } = this.dims();
    const st = this.state;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const s = (this.cw / LW) * this.dpr;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (!st) {
      ctx.fillStyle = "#1c130d";
      ctx.fillRect(0, 0, lw, lh);
      return;
    }
    const terrain = getTerrain(st.terrainId);
    const ice = st.iceAgeLeft > 0 && !terrain.coldImmune;
    const horizon = lh * 0.6;

    // 天空
    const sky = ctx.createLinearGradient(0, 0, 0, horizon + 20);
    let skyTop = terrain.palette.skyTop;
    let skyBottom = terrain.palette.skyBottom;
    if (ice) {
      skyTop = mix(skyTop, "#8aa6c4", 0.6);
      skyBottom = mix(skyBottom, "#e3eef8", 0.6);
    } else if (st.season === 3) {
      skyTop = mix(skyTop, "#8fa7c9", 0.35);
      skyBottom = mix(skyBottom, "#f0f4fa", 0.35);
    } else if (st.season === 2) {
      skyBottom = mix(skyBottom, "#ffd9a0", 0.35);
    } else if (st.season === 1) {
      skyTop = mix(skyTop, "#2f8fe0", 0.2);
    }
    sky.addColorStop(0, skyTop);
    sky.addColorStop(1, skyBottom);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, lw, horizon + 2);

    // 太阳 / 月亮
    const sunX = lw * 0.83;
    const sunY = lh * 0.2 + Math.sin(this.t * 0.2) * 2;
    ctx.save();
    ctx.globalAlpha = ice || st.season === 3 ? 0.55 : 1;
    const sunGrad = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, 54);
    sunGrad.addColorStop(0, st.season === 3 ? "#e8f1ff" : "#fff3b0");
    sunGrad.addColorStop(0.35, st.season === 3 ? "#cfe0ff" : "#ffd166");
    sunGrad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(sunX, sunY, 54, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = st.season === 3 ? "#f4f8ff" : "#ffe08a";
    ctx.beginPath();
    ctx.arc(sunX, sunY, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 云
    const cloudSpeed = 6;
    for (let i = 0; i < 3; i++) {
      const cx = ((i * 230 + 50 + this.t * cloudSpeed * (1 + i * 0.25)) % (lw + 170)) - 85;
      const cy = lh * (0.13 + i * 0.065);
      ctx.fillStyle = ice ? "rgba(235,242,250,0.75)" : "rgba(255,255,255,0.7)";
      for (const [ox, oy, r] of [[0, 0, 19], [21, -7, 22], [45, 0, 17], [22, 6, 20]] as const) {
        ctx.beginPath();
        ctx.arc(cx + ox, cy + oy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 远山
    const hillA = mix(terrain.palette.groundDark, skyBottom, 0.45);
    const hillB = mix(terrain.palette.groundDark, skyBottom, 0.22);
    this.drawHills(horizon, hillA, 0.45, 0);
    this.drawHills(horizon, hillB, 0.28, 130);

    // 地面
    const groundTop = mix(terrain.palette.ground, "#ffffff", ice ? 0.45 : st.season === 3 ? 0.22 : 0);
    const groundDark = mix(terrain.palette.groundDark, "#ffffff", ice ? 0.35 : st.season === 3 ? 0.15 : 0);
    ctx.fillStyle = groundTop;
    ctx.beginPath();
    ctx.moveTo(0, horizon + 14);
    ctx.quadraticCurveTo(lw * 0.3, horizon - 6, lw * 0.6, horizon + 8);
    ctx.quadraticCurveTo(lw * 0.85, horizon + 16, lw, horizon + 4);
    ctx.lineTo(lw, lh);
    ctx.lineTo(0, lh);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = groundDark;
    ctx.beginPath();
    ctx.ellipse(lw * 0.5, lh + 20, lw * 0.72, lh * 0.24, 0, 0, Math.PI * 2);
    ctx.fill();

    // 地形装饰
    this.drawTerrainProps(st.terrainId, horizon, lh);

    // 营地：火堆与小屋
    this.drawCamp(st, lw, lh);

    // 族人
    this.drawTribe(st, lw, lh);

    // 粒子
    this.drawParticles();

    // 冰河/冬天冷色调 + 暗角
    if (ice) {
      ctx.fillStyle = "rgba(180,215,245,0.14)";
      ctx.fillRect(0, 0, lw, lh);
    }
    const vig = ctx.createRadialGradient(lw / 2, lh / 2, lh * 0.34, lw / 2, lh / 2, lw * 0.66);
    vig.addColorStop(0, "rgba(0,0,0,0)");
    vig.addColorStop(1, "rgba(20,10,0,0.28)");
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, lw, lh);

    // 左上角季节/天气小标签
    ctx.font = "600 14px system-ui, 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(0,0,0,0.3)";
    const badge = `${SEASON_ICONS[st.season]} ${terrain.name}${ice ? " · 冰河期" : ""}`;
    const bw = ctx.measureText(badge).width + 20;
    this.roundRect(10, 10, bw, 26, 13);
    ctx.fill();
    ctx.fillStyle = "#fff8ec";
    ctx.fillText(badge, 21, 24);
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number): void {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  private drawHills(horizon: number, color: string, factor: number, offset: number): void {
    const ctx = this.ctx;
    const { lw } = this.dims();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, horizon + 20);
    for (let x = 0; x <= lw; x += 36) {
      const y =
        horizon + 4 -
        Math.abs(Math.sin((x + offset) * 0.007)) * 62 * factor -
        Math.sin((x + offset) * 0.018) * 20 * factor;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(lw, horizon + 30);
    ctx.lineTo(0, horizon + 30);
    ctx.closePath();
    ctx.fill();
  }

  private tree(x: number, baseY: number, scale: number, dark: boolean, t: number): void {
    const ctx = this.ctx;
    const sway = Math.sin(t * 1.2 + x * 0.05) * 2 * scale;
    ctx.fillStyle = "#5b3d27";
    ctx.fillRect(x - 4 * scale, baseY - 54 * scale, 8 * scale, 56 * scale);
    const leaf = dark ? "#2f6b3a" : "#3f8a4a";
    const leaf2 = dark ? "#285c32" : "#357a42";
    ctx.fillStyle = leaf;
    ctx.beginPath();
    ctx.arc(x + sway, baseY - 70 * scale, 26 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = leaf2;
    ctx.beginPath();
    ctx.arc(x - 18 * scale + sway, baseY - 56 * scale, 18 * scale, 0, Math.PI * 2);
    ctx.arc(x + 18 * scale + sway, baseY - 56 * scale, 18 * scale, 0, Math.PI * 2);
    ctx.arc(x + sway, baseY - 88 * scale, 18 * scale, 0, Math.PI * 2);
    ctx.fill();
  }

  private palm(x: number, baseY: number, scale: number, t: number): void {
    const ctx = this.ctx;
    const sway = Math.sin(t * 1.1 + x * 0.03) * 3 * scale;
    ctx.strokeStyle = "#7a5232";
    ctx.lineWidth = 7 * scale;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, baseY);
    ctx.quadraticCurveTo(x + 10 * scale, baseY - 40 * scale, x + 4 * scale + sway, baseY - 78 * scale);
    ctx.stroke();
    const topX = x + 4 * scale + sway;
    const topY = baseY - 78 * scale;
    ctx.lineWidth = 5 * scale;
    ctx.strokeStyle = "#2f7d46";
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI * 0.95 + (i * Math.PI) / 5;
      ctx.beginPath();
      ctx.moveTo(topX, topY);
      ctx.quadraticCurveTo(topX + Math.cos(a) * 24 * scale, topY + Math.sin(a) * 24 * scale - 8, topX + Math.cos(a) * 42 * scale, topY + Math.sin(a) * 18 * scale + 10 * scale);
      ctx.stroke();
    }
  }

  private drawTerrainProps(id: string, horizon: number, lh: number): void {
    const ctx = this.ctx;
    const { lw } = this.dims();
    const t = this.t;
    const baseY = horizon + 26;
    if (id === "jungle") {
      for (const [x, sc, d] of [[34, 0.78, true], [122, 0.98, false], [214, 0.7, true], [304, 0.88, true], [398, 1.02, false], [500, 0.8, false]] as const) {
        this.tree(x, baseY, sc, d, t);
      }
      // 藤蔓/灌木
      ctx.fillStyle = "#2c5e34";
      for (const x of [70, 168, 264, 352, 452, 516]) {
        ctx.beginPath();
        ctx.ellipse(x, baseY - 4, 26, 11, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (id === "beach") {
      ctx.fillStyle = "#3f8fc4";
      ctx.fillRect(0, horizon - 12, lw, 26);
      ctx.strokeStyle = "rgba(255,255,255,0.65)";
      ctx.lineWidth = 2;
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        for (let x = 0; x <= lw; x += 18) {
          const y = horizon - 3 + k * 7 + Math.sin(x * 0.05 + t * 1.6 + k) * 2.4;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      this.palm(42, baseY, 0.95, t);
      this.palm(128, baseY + 8, 1.05, t);
      ctx.fillStyle = "#9ad0e8";
      ctx.beginPath();
      ctx.ellipse(lw * 0.42, baseY + 4, 46, 8, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (id === "swamp") {
      ctx.fillStyle = "rgba(110,160,150,0.55)";
      for (const [x, y, rx] of [[124, baseY + 6, 66], [352, baseY + 12, 86], [492, baseY + 4, 40]] as const) {
        ctx.beginPath();
        ctx.ellipse(x, y, rx, 10, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      for (const [x, n] of [[42, 5], [186, 6], [268, 4], [436, 6]] as const) {
        for (let i = 0; i < n; i++) {
          const rx = x + i * 8 - n * 4;
          ctx.strokeStyle = i % 2 ? "#4d7a3a" : "#6b8f4a";
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.moveTo(rx, baseY);
          ctx.quadraticCurveTo(rx + 4, baseY - 20, rx + (i % 2 ? 6 : -5), baseY - 36 - (i % 3) * 5);
          ctx.stroke();
          ctx.fillStyle = "#6b4a2b";
          ctx.beginPath();
          ctx.ellipse(rx + (i % 2 ? 6 : -5), baseY - 38 - (i % 3) * 5, 3.2, 7, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      this.tree(384, baseY - 4, 0.78, true, t);
    } else if (id === "desert") {
      ctx.fillStyle = "#e3ba72";
      ctx.beginPath();
      ctx.ellipse(lw * 0.24, horizon + 26, 150, 30, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#d3a358";
      ctx.beginPath();
      ctx.ellipse(lw * 0.74, horizon + 32, 170, 34, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      for (const [x, sc] of [[52, 0.85], [296, 0.7], [508, 0.9]] as const) {
        ctx.fillStyle = "#4f8a4b";
        this.roundRect(x - 7 * sc, baseY - 44 * sc, 14 * sc, 46 * sc, 7 * sc);
        ctx.fill();
        this.roundRect(x - 21 * sc, baseY - 28 * sc, 11 * sc, 7 * sc, 3.5 * sc);
        ctx.fill();
        this.roundRect(x + 3 * sc, baseY - 20 * sc, 18 * sc, 7 * sc, 3.5 * sc);
        ctx.fill();
      }
    } else if (id === "oasis") {
      ctx.fillStyle = "#4aa6d8";
      ctx.beginPath();
      ctx.ellipse(lw * 0.42, baseY + 14, 125, 20, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.4)";
      ctx.beginPath();
      ctx.ellipse(lw * 0.42 - 30, baseY + 9, 45, 5, 0, 0, Math.PI * 2);
      ctx.fill();
      this.palm(44, baseY - 2, 1.0, t);
      this.palm(150, baseY + 6, 1.05, t);
      for (const [x, c] of [[lw * 0.28, "#ff8fab"], [lw * 0.36, "#ffd166"], [lw * 0.5, "#ff8fab"], [lw * 0.58, "#b197fc"]] as const) {
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.arc(x, baseY + 26 + (x % 3) * 3, 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
      void lh;
    }
  }

  private drawCamp(st: GameState, lw: number, lh: number): void {
    const ctx = this.ctx;
    const groundY = lh - 44;
    const fireX = lw - 112;
    const fireY = groundY - 6;
    const hutX = lw - 50;
    const hasFire = hasTech(st, "fire");

    // 小屋 / 长屋（以 (hutX, groundY) 为原点的局部坐标，缩放 0.86 适配竖屏宽度）
    ctx.save();
    ctx.translate(hutX, groundY);
    ctx.scale(0.86, 0.86);
    ctx.fillStyle = "rgba(0,0,0,0.18)";
    ctx.beginPath();
    ctx.ellipse(0, 2, 54, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    if (hasTech(st, "long_house")) {
      ctx.fillStyle = "#8b6b4a";
      ctx.fillRect(-48, -52, 96, 54);
      ctx.fillStyle = "#6b4f35";
      ctx.beginPath();
      ctx.moveTo(-58, -52);
      ctx.lineTo(0, -92);
      ctx.lineTo(58, -52);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#3d2a1c";
      this.roundRect(-12, -30, 24, 32, 10);
      ctx.fill();
      ctx.fillStyle = "#d9b382";
      ctx.fillRect(-30, -42, 10, 12);
      ctx.fillRect(20, -42, 10, 12);
    } else {
      ctx.fillStyle = "#a07a52";
      ctx.beginPath();
      ctx.moveTo(0, -76);
      ctx.lineTo(-44, 2);
      ctx.lineTo(44, 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#3d2a1c";
      ctx.beginPath();
      ctx.moveTo(0, -38);
      ctx.lineTo(-16, 2);
      ctx.lineTo(16, 2);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#6b4a2b";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, -76);
      ctx.lineTo(0, -92);
      ctx.stroke();
    }
    ctx.restore();

    // 火堆
    ctx.fillStyle = "rgba(0,0,0,0.2)";
    ctx.beginPath();
    ctx.ellipse(fireX, fireY + 4, 30, 8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#6b6b6b";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.ellipse(fireX, fireY, 20, 7, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "#5b3d27";
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(fireX - 12, fireY + 4);
    ctx.lineTo(fireX + 10, fireY - 6);
    ctx.moveTo(fireX + 12, fireY + 4);
    ctx.lineTo(fireX - 10, fireY - 6);
    ctx.stroke();
    if (hasFire) {
      const flick = 1 + Math.sin(this.t * 11) * 0.12 + Math.sin(this.t * 6.3) * 0.08;
      const glow = ctx.createRadialGradient(fireX, fireY - 14, 4, fireX, fireY - 14, 86 * flick);
      glow.addColorStop(0, "rgba(255,190,80,0.5)");
      glow.addColorStop(0.5, "rgba(255,140,50,0.16)");
      glow.addColorStop(1, "rgba(255,140,50,0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(fireX, fireY - 14, 86 * flick, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ff8c2a";
      ctx.beginPath();
      ctx.moveTo(fireX - 11, fireY - 2);
      ctx.quadraticCurveTo(fireX - 8, fireY - 30 * flick, fireX, fireY - 40 * flick);
      ctx.quadraticCurveTo(fireX + 9, fireY - 26 * flick, fireX + 11, fireY - 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#ffd166";
      ctx.beginPath();
      ctx.moveTo(fireX - 5, fireY - 2);
      ctx.quadraticCurveTo(fireX - 2, fireY - 20 * flick, fireX, fireY - 27 * flick);
      ctx.quadraticCurveTo(fireX + 3, fireY - 16 * flick, fireX + 5, fireY - 2);
      ctx.closePath();
      ctx.fill();
    }
  }

  private drawTribe(st: GameState, lw: number, lh: number): void {
    const alive = aliveMembers(st);
    const groundY = lh - 44;
    const left = 28;
    const right = lw - 160;
    const span = right - left;
    const hits: Hit[] = [];
    const n = alive.length;

    // 人多时分成前后两排：后排站在远处（更高、略小），前排站在营地前；先画后排再画前排
    const lanes: { members: Member[]; feetY: number; rowScale: number; row: number }[] = [];
    if (n <= 8) {
      lanes.push({ members: alive, feetY: groundY, rowScale: 1, row: 0 });
    } else {
      const frontCount = Math.ceil(n / 2);
      const backCount = n - frontCount;
      lanes.push({ members: alive.slice(0, backCount), feetY: groundY - 84, rowScale: 0.92, row: 1 });
      lanes.push({ members: alive.slice(backCount, backCount + frontCount), feetY: groundY, rowScale: 1, row: 0 });
    }

    for (const lane of lanes) {
      const members = lane.members;
      const m = members.length;
      const step = m <= 1 ? 0 : Math.min(64, span / (m - 1));
      const startX = m === 1 ? (left + right) / 2 : left + (span - step * (m - 1)) / 2;
      members.forEach((mb, i) => {
        const x = startX + i * step;
        const ageScale = mb.age < 8 ? 0.7 : mb.age <= 14 ? 0.86 : mb.age > mb.lifespan - 10 ? 0.94 : 1;
        const scale = ageScale * lane.rowScale;
        const bob =
          mb.assigned === "rest"
            ? Math.sin(this.t * 1.2 + i + lane.row) * 0.8
            : Math.sin(this.t * 2.4 + i * 1.7 + lane.row) * 1.6;
        const selected = mb.id === this.selectedId;
        this.drawMember(mb, x, lane.feetY + bob, scale, st.leaderId === mb.id, selected);
        hits.push({
          id: mb.id,
          x,
          w: Math.max(34, step * 0.9),
          top: lane.feetY - 120 * scale,
          bottom: lane.feetY + 24,
        });
      });
    }
    this.hits = hits;
  }

  private drawMember(m: Member, x: number, y: number, s: number, isLeader: boolean, selected: boolean): void {
    const ctx = this.ctx;
    const skin = m.albino ? "#f4ece7" : "#dba26f";
    const hair = m.albino ? "#ffffff" : m.age >= 40 ? "#d9d5cb" : m.gender === "m" ? "#3a2a20" : "#5a3524";
    const cloth = m.albino ? "#cfc4e8" : m.gender === "m" ? "#8a5a3c" : "#b96a4c";
    const clothDark = m.albino ? "#9c8fc4" : m.gender === "m" ? "#6d462d" : "#955238";

    // 影子
    ctx.fillStyle = "rgba(0,0,0,0.22)";
    ctx.beginPath();
    ctx.ellipse(x, y + 3, 17 * s, 5 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    // 选中光环
    if (selected) {
      ctx.strokeStyle = "#ffd166";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(x, y + 3, 23 * s + 3, 8 * s + 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    const headR = 8 * s;
    const headY = y - 34 * s;
    // 腿
    ctx.fillStyle = "#4a3326";
    ctx.fillRect(x - 7 * s, y - 13 * s, 5 * s, 13 * s);
    ctx.fillRect(x + 2 * s, y - 13 * s, 5 * s, 13 * s);
    // 身体（兽皮衣）
    ctx.fillStyle = cloth;
    this.roundRect(x - 10 * s, y - 29 * s, 20 * s, 18 * s, 5 * s);
    ctx.fill();
    ctx.fillStyle = clothDark;
    ctx.fillRect(x - 10 * s, y - 17 * s, 20 * s, 3 * s);
    // 手臂
    ctx.fillStyle = skin;
    this.roundRect(x - 14 * s, y - 27 * s, 4.5 * s, 14 * s, 2.5 * s);
    ctx.fill();
    this.roundRect(x + 9.5 * s, y - 27 * s, 4.5 * s, 14 * s, 2.5 * s);
    ctx.fill();
    // 孕肚
    if (m.pregnant) {
      ctx.fillStyle = mix(cloth, "#ffffff", 0.12);
      ctx.beginPath();
      ctx.arc(x + (m.gender === "f" ? 5 * s : 0), y - 20 * s, 8 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    // 头
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.arc(x, headY, headR, 0, Math.PI * 2);
    ctx.fill();
    // 头发
    ctx.fillStyle = hair;
    ctx.beginPath();
    ctx.arc(x, headY - 1 * s, headR, Math.PI * 1.05, Math.PI * 1.95);
    ctx.closePath();
    ctx.fill();
    if (m.gender === "f" && m.age >= 8) {
      ctx.beginPath();
      ctx.arc(x - headR + 1 * s, headY + 2 * s, 3 * s, 0, Math.PI * 2);
      ctx.arc(x + headR - 1 * s, headY + 2 * s, 3 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    // 眼睛
    ctx.fillStyle = "#231710";
    ctx.beginPath();
    ctx.arc(x - 3 * s, headY + 1 * s, 1.1 * s, 0, Math.PI * 2);
    ctx.arc(x + 3 * s, headY + 1 * s, 1.1 * s, 0, Math.PI * 2);
    ctx.fill();
    // 族长羽冠
    if (isLeader) {
      ctx.fillStyle = "#f2c14e";
      ctx.beginPath();
      ctx.moveTo(x - 9 * s, headY - headR + 1 * s);
      ctx.lineTo(x - 6 * s, headY - headR - 8 * s);
      ctx.lineTo(x - 2 * s, headY - headR - 2 * s);
      ctx.lineTo(x, headY - headR - 10 * s);
      ctx.lineTo(x + 2 * s, headY - headR - 2 * s);
      ctx.lineTo(x + 6 * s, headY - headR - 8 * s);
      ctx.lineTo(x + 9 * s, headY - headR + 1 * s);
      ctx.closePath();
      ctx.fill();
    }

    // 行动图标
    const handler = m.assigned === "hunt" && m.abortHunt ? { icon: "✋" } : ACTION_MAP[m.assigned];
    ctx.font = "17px 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif";
    ctx.fillText(handler.icon, x, headY - headR - (isLeader ? 22 : 13) * s);

    // 状态角标
    if (m.health === "injured") {
      ctx.font = "13px sans-serif";
      ctx.fillText("🤕", x + 14 * s, headY - 4 * s);
    } else if (m.health === "sick") {
      ctx.font = "13px sans-serif";
      ctx.fillText("🤒", x + 14 * s, headY - 4 * s);
    }
    if (m.pregnant) {
      ctx.font = "12px sans-serif";
      ctx.fillText("💗", x - 15 * s, headY - 2 * s);
    }

    // 名字
    ctx.font = selected ? "700 15px system-ui, 'Microsoft YaHei', sans-serif" : "600 13px system-ui, 'Microsoft YaHei', sans-serif";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(25,14,6,0.75)";
    ctx.strokeText(m.name, x, y + 15);
    ctx.fillStyle = selected ? "#ffd166" : m.albino ? "#f3e9ff" : "#fff8ec";
    ctx.fillText(m.name, x, y + 15);
  }

  private drawParticles(): void {
    const ctx = this.ctx;
    for (const p of this.particles) {
      const a = Math.max(0, Math.min(1, p.life / Math.min(p.max, 1.2)));
      ctx.globalAlpha = p.kind === "flake" ? Math.min(0.9, a * 1.2) : a;
      ctx.fillStyle = p.color;
      if (p.kind === "rect") {
        ctx.fillRect(p.x, p.y, p.size, p.size * 3);
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }
}


