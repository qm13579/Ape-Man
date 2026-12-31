import {
  ACTION_MAP,
  ACTIONS,
  ERAS,
  PRAYER,
  RATING,
  SEASONS_META,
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
} from "./uiHelpers";
import { canPray, pray } from "../game/prayer";
import { migrationCheck, resolveSeason, restoreSnapshot, tribeAdvice } from "../game/resolver";
import { clearSave, hasSave, loadGame, loadSettings, saveGame, saveSettings } from "../game/save";
import {
  aliveMembers,
  avgBrain,
  countAlive,
  createNewGame,
  findMember,
  gatherBaseYield,
  getLeader,
  hasTech,
  levelOf,
} from "../game/state";
import type { Action, EventCard, GameSettings, GameState, LogEntry, Member, ReportSummary, SeasonReport, TechDef } from "../game/types";
import { Scene, type SceneFx } from "../render/scene";
import { avatarSvg } from "./avatar";
import { setSoundEnabled, sfx } from "./sfx";

/* ------------------------------------------------------------------ */
/* 模块状态                                                            */
/* ------------------------------------------------------------------ */

let state: GameState | null = null;
let settings: GameSettings = loadSettings();
let selectedId: number | null = null;
let scene: Scene | null = null;
let envOpen = false;
let quickOpen = false;
let tribeOpen = false;
let lastPlan: Record<number, { action: Action; abort: boolean }> = {};
let toastTimer: number | undefined;
let currentOnClose: (() => void) | null = null;
let lastFocused: HTMLElement | null = null;

function onModalKeydown(e: KeyboardEvent): void {
  const ov = document.getElementById("overlay");
  if (!ov || ov.classList.contains("hidden")) return;
  if (e.key === "Escape") {
    if (ov.querySelector("[data-mclose]")) {
      e.preventDefault();
      closeModal();
    }
    return;
  }
  if (e.key !== "Tab") return;
  const items = ov.querySelectorAll<HTMLElement>('button:not([disabled]), select, [href], input, [tabindex]:not([tabindex="-1"])');
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && (document.activeElement === first || document.activeElement === ov.querySelector(".modal"))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}
document.addEventListener("keydown", onModalKeydown);

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

function toast(msg: string, ms = 2400): void {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("show"), ms);
}

function genderSign(m: Member): string {
  return m.gender === "m" ? "♂" : "♀";
}

function healthText(m: Member): string {
  return m.health === "healthy" ? "健康" : m.health === "injured" ? "受伤" : "生病";
}

function needFood(st: GameState): number {
  const pop = countAlive(st);
  return Math.max(1, pop - (hasTech(st, "long_house") ? 2 : 0));
}

/* ------------------------------------------------------------------ */
/* 弹窗系统                                                            */
/* ------------------------------------------------------------------ */

interface ModalAction {
  id: string;
  label: string;
  kind?: "primary" | "ghost" | "danger" | "green" | "small";
}

interface ModalOpts {
  title: string;
  html: string;
  actions?: ModalAction[];
  narrow?: boolean;
  closable?: boolean;
  onAction?: (id: string) => void;
  onMount?: (root: HTMLElement) => void;
  onClose?: () => void;
}

function kindClass(kind?: string): string {
  if (kind === "primary") return "primary";
  if (kind === "green") return "green";
  if (kind === "danger") return "danger";
  if (kind === "ghost") return "ghost";
  if (kind === "small") return "small";
  return "";
}

function openModal(o: ModalOpts): void {
  const ov = $("overlay");
  const actions = o.actions ?? [];
  const closable = o.closable !== false;
  lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  ov.innerHTML = `<div class="modal ${o.narrow ? "narrow" : ""}" role="dialog" aria-modal="true" tabindex="-1">
    <div class="modalHead"><div class="modalTitle">${o.title}</div>${closable ? `<button class="modalClose" data-mclose aria-label="关闭">✕</button>` : ""}</div>
    <div class="modalBody">${o.html}</div>
    ${actions.length ? `<div class="modalActions">${actions.map((a) => `<button class="btn ${kindClass(a.kind)}" data-mid="${a.id}">${a.label}</button>`).join("")}</div>` : ""}
  </div>`;
  ov.classList.remove("hidden");
  currentOnClose = o.onClose ?? null;
  ov.querySelectorAll<HTMLButtonElement>("[data-mid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      sfx("click");
      o.onAction?.(btn.dataset.mid ?? "");
    });
  });
  ov.querySelector<HTMLButtonElement>("[data-mclose]")?.addEventListener("click", () => {
    sfx("click");
    closeModal();
  });
  ov.onclick = (e) => {
    if (e.target === ov && closable) closeModal();
  };
  o.onMount?.(ov);
  // 把焦点移入弹窗，避免键盘/读屏仍停留在背景页面上
  ov.querySelector<HTMLElement>(".modal")?.focus({ preventScroll: true });
}

function closeModal(): void {
  const ov = $("overlay");
  ov.classList.add("hidden");
  ov.innerHTML = "";
  ov.onclick = null;
  const cb = currentOnClose;
  currentOnClose = null;
  if (lastFocused && lastFocused.isConnected) lastFocused.focus({ preventScroll: true });
  lastFocused = null;
  cb?.();
}

/* ------------------------------------------------------------------ */
/* 主菜单                                                              */
/* ------------------------------------------------------------------ */

function hideMenu(): void {
  const ml = $("menuLayer");
  ml.classList.add("hidden");
  ml.innerHTML = "";
}

function showMenu(): void {
  state = null;
  selectedId = null;
  envOpen = false;
  quickOpen = false;
  tribeOpen = false;
  scene?.setCompact(false);
  const ml = $("menuLayer");
  ml.classList.remove("hidden");
  const saved = loadGame();
  const cont = saved
    ? `<button class="menuBtn primary" data-menu="continue">▶ 继续游戏<small>第 ${saved.year} 年 · ${seasonLabel(saved.season)}季 · ${countAlive(saved)} 人</small></button>`
    : "";
  const newCls = saved ? "" : "primary";
  ml.innerHTML = `<div class="menuCard">
    <div class="menuEmblem">🦍</div>
    <div class="menuTitle">猿人时代</div>
    <div class="menuSub">复刻版 · 回合制部落生存模拟</div>
    <div class="menuBtns">
      ${cont}
      <button class="menuBtn ${newCls}" data-menu="new">🆕 新游戏</button>
      <button class="menuBtn" data-menu="help">📖 玩法说明</button>
      <button class="menuBtn" data-menu="settings">⚙️ 设置</button>
    </div>
    <div class="menuFoot">以“季”为回合 · 分配行动 → 结算 · 带领部落从猿人时代走进智人时代<br/>存档保存在本机浏览器中</div>
  </div>`;
  ml.querySelectorAll<HTMLButtonElement>("[data-menu]").forEach((btn) => {
    btn.addEventListener("click", () => {
      sfx("click");
      const act = btn.dataset.menu;
      if (act === "continue") continueGame();
      else if (act === "new") askNewGame();
      else if (act === "help") openHelp();
      else if (act === "settings") openSettings();
    });
  });
}

function continueGame(): void {
  const loaded = loadGame();
  if (!loaded) {
    toast("没有找到存档");
    showMenu();
    return;
  }
  state = loaded;
  settings = { ...settings, ...loaded.settings, popCap: loaded.popCap };
  setSoundEnabled(settings.sound);
  selectedId = null;
  envOpen = false;
  quickOpen = false;
  tribeOpen = false;
  hideMenu();
  renderAll();
  if (state.phase === "allocation") toast(`欢迎回来！第 ${state.year} 年 · ${seasonLabel(state.season)}季`);
}

function askNewGame(): void {
  if (!hasSave()) {
    startNewGame();
    return;
  }
  openModal({
    title: "🆕 开始新游戏",
    narrow: true,
    html: `<p class="doc"><b>已有存档会被覆盖</b>，当前进度无法恢复（旧局不会继承）。确定要开始新一局吗？</p>`,
    actions: [
      { id: "cancel", label: "取消", kind: "ghost" },
      { id: "ok", label: "开始新游戏", kind: "primary" },
    ],
    onAction: (id) => {
      closeModal();
      if (id === "ok") startNewGame();
    },
  });
}

function startNewGame(): void {
  closeModal();
  settings = loadSettings();
  setSoundEnabled(settings.sound);
  state = createNewGame({ sound: settings.sound, popCap: settings.popCap });
  selectedId = null;
  envOpen = false;
  quickOpen = false;
  tribeOpen = false;
  lastPlan = {};
  hideMenu();
  saveGame(state);
  renderAll();
  sfx("resolve");
  toast("新游戏开始！分配行动后点击「开始结算」", 3000);
}

/* ------------------------------------------------------------------ */
/* 渲染：顶部状态栏                                                    */
/* ------------------------------------------------------------------ */

function chip(html: string, cls = "", title = ""): string {
  return `<span class="chip ${cls}"${title ? ` title="${esc(title)}"` : ""}>${html}</span>`;
}

function renderTop(): void {
  const st = state!;
  const terrain = getTerrain(st.terrainId);
  const temp = temperatureOf(st);
  const pop = countAlive(st);
  const alive = aliveMembers(st);
  const need = needFood(st);
  const avg = avgBrain(st);
  const sick = alive.filter((m) => m.health !== "healthy").length;

  const tempTitle = isTooColdForPregnancy(st)
    ? "气温太低：恋人一起休息也无法受孕（发明火后可取暖）。"
    : temp < 5
      ? "天气寒冷，但恋人一起休息仍可备孕。"
      : "气温适宜。";
  const foodCls = st.food < need ? "danger" : st.food < need * 2 ? "warn" : "good";
  const foodTitle = `当前食物 ${Math.round(st.food * 10) / 10} 份 / 每季需消耗 ${need} 份（${pop} 人${hasTech(st, "long_house") ? "，长屋 -2" : ""}）。健康人口区间 7–9 人。`;
  const alerts = (st.iceAgeLeft > 0 ? 1 : 0) + (sick > 0 ? 1 : 0) + (st.pendingMigration ? 1 : 0) + (st.tools <= 0 ? 1 : 0);
  const eraNow = eraByBrain(avg);
  const nextThreshold = ERAS[eraNow + 1]?.threshold;

  // 顶栏保留 5 个核心指标；天气/地形/灾害等收进「季节」下拉面板
  const toolTitle = `石器（武器）数量：${st.tools}，最多可储备 500 件。当前工具熟练度 ${st.toolValue}。`;
  $("stats").innerHTML = `<button class="chip statBtn ${alerts > 0 ? "warn" : ""}" id="envToggle" aria-expanded="${envOpen}" title="第${st.year}年${seasonLabel(st.season)}季 · 点击查看天气、地形等环境详情">${SEASONS_META.icons[st.season]}${st.year}年·${seasonLabel(st.season)}<span class="caret">${envOpen ? "▴" : "▾"}</span></button>${chip(
    `🍖 <b>${Math.round(st.food * 10) / 10}</b><span class="statDen">/${need}</span>`,
    foodCls,
    foodTitle,
  )}${chip(`👥 <b>${pop}</b>/${st.popCap}`, pop < 7 ? "warn" : "", "人口健康区间为 7–9 人；满员时新生儿出生会有人自动迁离。")}${chip(
    `🧠 <b>${avg}</b><span class="statDen">${nextThreshold ? `/${nextThreshold}` : ""}</span>`,
    "",
    nextThreshold ? `平均脑容量：当前 ${avg}cc，距下一阶段目标 ${nextThreshold}cc。` : "平均脑容量：已达最终时代目标。",
  )}${chip(
    `🔨 <b>${st.tools}</b>`,
    st.tools <= 0 ? "warn" : "",
    toolTitle,
  )}`;

  const popEl = $("envPop");
  if (envOpen) {
    const alertRows: string[] = [];
    if (st.iceAgeLeft > 0) alertRows.push(`<div class="envAlert">🧊 冰河期 <b>剩 ${Math.ceil(st.iceAgeLeft / 4)} 年</b>：非绿洲地形产出大减；没有火时冬季会冻死人。</div>`);
    if (sick > 0) alertRows.push(`<div class="envAlert">🤕 伤病 <b>${sick} 人</b>：受伤者无法狩猎/掠夺，伤病者产出减半；安排「休息」可恢复。</div>`);
    if (st.pendingMigration) alertRows.push(`<div class="envAlert">🧭 本季将迁徙至 <b>${esc(getTerrain(st.pendingMigration).name)}</b>，不进行生产。</div>`);
    if (st.tools <= 0) alertRows.push(`<div class="envAlert">🔨 没有石器：无法狩猎与制作，也难以抵御战斗。</div>`);
    popEl.innerHTML = `<div class="envGrid">
        <div class="envRow" title="${esc(tempTitle)}"><span>🌡️ 气温</span><b>${temp}°C</b></div>
        <div class="envRow" title="${esc(terrain.desc)}"><span>${terrain.icon} 地形</span><b>${esc(terrain.name)}</b></div>
        <div class="envRow" title="石器是狩猎与战斗的核心，最多可储备 500 件。"><span>🔨 石器</span><b>${st.tools} · 熟练度 ${st.toolValue}</b></div>
        <div class="envRow" title="${esc(foodTitle)}"><span>🍖 每季消耗</span><b>${need} 份食物</b></div>
      </div>
      <div class="envDesc">${esc(terrain.desc)}</div>
      ${alertRows.join("") || `<div class="envOk">✅ 当前没有灾害或异常状态。</div>`}`;
  } else {
    popEl.innerHTML = "";
  }
  $("envToggle").addEventListener("click", (e) => {
    e.stopPropagation();
    envOpen = !envOpen;
    sfx("click");
    renderTop();
  });

  const advice = tribeAdvice(st);
  const advEl = $("advice");
  const extra = st.pendingMigration
    ? ` 本季将举族迁徙至${getTerrain(st.pendingMigration).name}，不进行生产。`
    : st.iceAgeLeft > 0 && st.terrainId !== "oasis"
      ? " 冰河期：可考虑用「迁徙」前往绿洲避难。"
      : "";
  advEl.className = advice.level;
  advEl.textContent = `${advice.level === "ok" ? "✅" : advice.level === "warn" ? "⚠️" : "🚨"} ${advice.text}${extra}`;
}

/* ------------------------------------------------------------------ */
/* 渲染：右侧面板（时代 / 发明 / 祈祷）                                 */
/* ------------------------------------------------------------------ */

function techHint(t: TechDef): string {
  const req = t.requires;
  const parts: string[] = [];
  if (req.techs?.length) parts.push(`前置：${req.techs.map((id) => TECH_MAP[id]?.name ?? id).join("、")}`);
  if (req.minToolValue != null) parts.push(`工具熟练度 ≥ ${req.minToolValue}`);
  if (req.minBrain != null) parts.push(`平均脑容量 ≥ ${req.minBrain}cc`);
  if (req.terrain) parts.push(`需在${getTerrain(req.terrain).name}地形`);
  if (req.eraMin != null) parts.push(`需进入${ERAS[req.eraMin].name}`);
  parts.push(t.trigger === "rest" ? "安排族人休息时触发" : "每季结算时触发");
  return parts.join("；");
}

function openEraInfo(): void {
  if (!state) return;
  const st = state;
  const avg = avgBrain(st);
  const era = eraByBrain(avg);
  const cur = ERAS[era];
  const next = ERAS[era + 1];
  const start = era === 0 ? 430 : cur.threshold;
  const end = next ? next.threshold : 1200;
  const pct = Math.max(0, Math.min(100, ((avg - start) / (end - start)) * 100));
  const stages = ERAS.map(
    (e) => `<div class="eraStage ${e.id <= st.era ? "on" : ""}"><span class="eraStageIcon">${e.icon}</span><b>${esc(e.name)}</b><small>${e.id === 0 ? "起始时代" : `平均脑容量 ≥ ${e.threshold}cc`}</small></div>`,
  ).join("");
  const html = `<div class="eraHead">
      <span class="eraNow">${cur.icon} ${esc(cur.name)}</span>
      <span class="eraAvg">平均脑容量 <b>${avg}cc</b></span>
    </div>
    <div class="eraTrack big"><div class="eraFill" style="width:${pct.toFixed(1)}%"></div></div>
    <div class="eraNext">${next ? `距【${esc(next.name)}】还差 <b>${Math.max(0, next.threshold - avg)}cc</b>` : "已达最终时代 🎉"}</div>
    <div class="eraStagesList">${stages}</div>
    <p class="smallNote" style="margin-bottom:0">${esc(cur.desc)}${next ? ` 进入${esc(next.name)}后：${esc(next.desc)}` : ""}</p>`;
  openModal({
    title: "🧠 时代进度",
    narrow: true,
    html,
    actions: [{ id: "close", label: "关闭", kind: "ghost" }],
    onAction: () => closeModal(),
  });
}

function openTechInfo(): void {
  if (!state) return;
  const st = state;
  const cards = TECHS.map((t) => {
    const owned = st.techs.includes(t.id);
    return `<div class="techCard ${owned ? "owned" : ""}">
      <div class="techIcon">${owned ? t.icon : "❓"}</div>
      <div class="techBody">
        <div class="techName">${owned ? esc(t.name) : "？？？"}${owned ? ` <span class="tag">已发明</span>` : ""}</div>
        <div class="techEffect">${owned ? esc(t.effect) : "尚未发明"}</div>
        <div class="techHint">${esc(owned ? t.desc : `${t.desc}（${techHint(t)}）`)}</div>
      </div>
    </div>`;
  }).join("");
  const gatherNote = hasTech(st, "container") ? "容器已发明：每人采集 3 份。" : "发明容器后每人采集 3 份。";
  const html = `<div class="smallNote" style="margin-bottom:8px">工具熟练度 <b style="color:var(--amber2)">${st.toolValue}</b> · 下一里程碑 ${st.toolMilestone}（休息时可革新）。石刀：15 普通、30–40 锋利。${gatherNote}</div>
    <div class="techCards">${cards}</div>`;
  openModal({
    title: `💡 发明与科技（${st.techs.length}/${TECHS.length}）`,
    html,
    actions: [{ id: "close", label: "关闭", kind: "ghost" }],
    onAction: () => closeModal(),
  });
}

function openPrayerInfo(): void {
  if (!state) return;
  const st = state;
  const leader = getLeader(st);
  const check = canPray(st);
  const effects = PRAYER.effects.map((e) => `<li>${e.icon} <b>${esc(e.name)}</b>：${esc(e.desc)}</li>`).join("");
  const leaderLine = leader
    ? `族长 ${esc(leader.name)} · 领导 ${leader.skills.lead} · 余寿 ${Math.max(0, leader.lifespan - leader.age)} 年`
    : "部落里没有族长";
  const note = !leader
    ? "没有族长时无法祈祷。"
    : !check.ok
      ? check.reason
      : `消耗族长 ${PRAYER.lifespanCost} 年寿命，冷却 ${PRAYER.cooldownSeasons} 季，效果随机。`;
  const html = `<div class="eventDesc"><b style="color:var(--amber2)">${leaderLine}</b></div>
    <p class="smallNote">${esc(note)}</p>
    <div class="rTitle" style="border-radius:10px;border:1px solid var(--line);margin:8px 0 6px">🙏 随机效果</div>
    <ul class="doc" style="margin:0;padding-left:20px">${effects}</ul>`;
  openModal({
    title: "🙏 族长祈祷",
    narrow: true,
    html,
    actions: check.ok
      ? [
          { id: "cancel", label: "再想想", kind: "ghost" },
          { id: "pray", label: `🙏 祈祷（-${PRAYER.lifespanCost} 年）`, kind: "primary" },
        ]
      : [{ id: "close", label: "关闭", kind: "ghost" }],
    onAction: (id) => {
      if (id === "pray") {
        closeModal();
        handlePray();
      } else closeModal();
    },
  });
}

function renderSide(): void {
  const st = state!;
  const avg = avgBrain(st);
  const era = eraByBrain(avg);
  const cur = ERAS[era];
  const next = ERAS[era + 1];
  const start = era === 0 ? 430 : cur.threshold;
  const end = next ? next.threshold : 1200;
  const pct = Math.max(0, Math.min(100, ((avg - start) / (end - start)) * 100));
  const pCheck = canPray(st);
  const side = $("sidePanel");
  // 精简为一条状态条：时代进度 + 发明 / 祈祷入口（详情由控件按需弹出）
  side.innerHTML = `<div class="panel sidePanel">
    <button class="sideEra" id="btnEra" title="查看时代进度详情">
      <div class="sideEraTop">
        <span class="eraNow">${cur.icon} ${esc(cur.name)}</span>
        <span class="eraAvg"><b>${avg}cc</b>${next ? ` / ${next.threshold}cc` : " · 已满"}</span>
      </div>
      <div class="eraTrack"><div class="eraFill" style="width:${pct.toFixed(1)}%"></div></div>
    </button>
    <button class="sideCtl" id="btnTech" title="查看已发明与未解锁的科技详情"><span class="sideCtlIc">💡</span><span>发明</span><b>${st.techs.length}/${TECHS.length}</b></button>
    <button class="sideCtl ${pCheck.ok ? "" : "off"}" id="btnPrayer" title="${esc(pCheck.ok ? "向族长祈祷" : pCheck.reason)}"><span class="sideCtlIc">🙏</span><span>祈祷</span></button>
  </div>`;
  $("btnEra").addEventListener("click", () => {
    sfx("click");
    openEraInfo();
  });
  $("btnTech").addEventListener("click", () => {
    sfx("click");
    openTechInfo();
  });
  $("btnPrayer").addEventListener("click", () => {
    sfx("click");
    openPrayerInfo();
  });
}

function handlePray(): void {
  if (!state) return;
  const res = pray(state);
  if (!res.ok) {
    toast(res.message);
    return;
  }
  sfx("pray");
  scene?.fx("pray");
  saveGame(state);
  renderAll();
  openModal({
    title: "🙏 族长祈祷",
    narrow: true,
    html: `<div class="outcome ${res.kind === "bad" ? "defeat" : "victory"}">
      <div class="outcomeTitle">${res.icon ?? "🙏"} ${esc(res.name ?? "")}</div>
      <div class="eventDesc">${esc(res.message)}</div>
      <div class="eventHint">结果已写入部落日志。族长已献祭 ${PRAYER.lifespanCost} 年寿命，冷却 ${PRAYER.cooldownSeasons} 季。</div>
    </div>`,
    actions: [{ id: "ok", label: "知道了", kind: "primary" }],
    onAction: () => closeModal(),
  });
}

/* ------------------------------------------------------------------ */
/* 渲染：族人列表                                                      */
/* ------------------------------------------------------------------ */

function memberCard(m: Member, st: GameState): string {
  const isLeader = st.leaderId === m.id;
  const child = m.age < 8;
  const expanded = m.id === selectedId;
  const cls = [
    "member",
    expanded ? "selected" : "",
    isLeader ? "leader" : "",
    m.albino ? "albino" : "",
    m.pregnant ? "preg" : "",
  ].join(" ");
  const lover = findMember(st, m.loverId);
  const rel = lover && lover.alive ? `💕${lover.name}${m.spouseId === lover.id ? "（配偶）" : ""}` : "";
  const tags: string[] = [];
  if (isLeader) tags.push(`<span class="tag leaderTag">👑族长</span>`);
  if (m.albino) tags.push(`<span class="tag albinoTag">白子</span>`);
  if (m.pregnant) tags.push(`<span class="tag pregTag">怀孕${m.pregnant.seasonsLeft}季</span>`);
  if (m.health === "injured") tags.push(`<span class="tag injTag">受伤</span>`);
  if (m.health === "sick") tags.push(`<span class="tag sickTag">生病</span>`);
  if (child) tags.push(`<span class="tag childTag">孩子</span>`);
  // 基本信息已在卡片上常驻显示，展开后只补充伴侣/白子这类额外信息，避免重复
  const moreSub = [rel, m.albino ? "不可婚育" : ""].filter(Boolean).join(" · ");
  const skill = (icon: string, v: number) => `<span class="sk ${v >= 40 ? "hi" : ""}" title="${icon}">${icon}<b>${v}</b></span>`;
  // 年龄/等级/健康常驻显示一行，完整信息（伴侣、技能数值等）仍在点击 ▾ 后展开
  const meta = `${genderSign(m)} ${m.age}岁 · Lv.${levelOf(m)} · ${healthText(m)} · 寿${m.lifespan}`;
  const actBtns = child
    ? `<button class="actBtn on wide" style="--actColor:${ACTION_MAP.rest.color}" data-act="rest" data-id="${m.id}" title="8 岁以下的孩子只能休息"><span class="ic">${ACTION_MAP.rest.icon}</span><span>休息 · 孩子只能休息</span></button>`
    : ACTIONS.map((a) => {
        const on = m.assigned === a.id;
        const aborting = on && a.id === "hunt" && m.abortHunt;
        const tip = aborting
          ? "狩猎（已开启终止狩猎：仍增加狩猎经验，但不捕猎、不冒险）"
          : `${a.name}：${a.desc}`;
        return `<button class="actBtn ${on ? "on" : ""}" style="--actColor:${a.color}" data-act="${a.id}" data-id="${m.id}" title="${esc(tip)}"><span class="ic">${aborting ? "✋" : a.icon}</span>${aborting ? "终止" : a.name}</button>`;
      }).join("");
  const abortRow =
    m.assigned === "hunt" && !child
      ? `<button class="abortBtn ${m.abortHunt ? "on" : ""}" data-abort="${m.id}" title="选择狩猎后不实际捕猎直接终止：仍增加狩猎经验，但不消耗额外资源、没有狩猎风险。">✋ 终止狩猎</button>`
      : "";
  // 年龄/等级/寿命/伴侣、技能、终止狩猎、同工种等次要信息默认全部收起，点击 ▾ 后再展开
  const more = expanded
    ? `<div class="mMore">
        ${moreSub ? `<div class="mSub mSubFull" title="${esc(moreSub)}">${esc(moreSub)}</div>` : ""}
        <div class="mSkills">${skill("🌿", m.skills.gather)}${skill("🏹", m.skills.hunt)}${skill("🔨", m.skills.craft)}${skill("👑", m.skills.lead)}</div>
        <div class="mFoot">${abortRow}${child ? `<span class="smallNote">孩子只能休息</span>` : ""}<button class="copyBtn" data-copy="${m.id}" title="让所有 8 岁以上能劳作的族人都改为与 ${esc(m.name)} 相同的行动（同工种批量分配）">📋 同工种</button></div>
      </div>`
    : "";
  return `<div class="${cls}" data-id="${m.id}">
    <div class="mHead">
      <button class="avatarBtn" data-avatar="${m.id}" title="点击查看 ${esc(m.name)} 的详情与关系">${avatarSvg(m, isLeader)}</button>
      <div class="mInfo">
        <div class="mName"><span>${esc(m.name)}</span>${tags.join("")}</div>
      </div>
      <button class="mToggle ${expanded ? "on" : ""}" data-toggle="${m.id}" aria-expanded="${expanded}" aria-label="${expanded ? "收起" : "展开"} ${esc(m.name)} 的详情" title="${expanded ? "收起" : "展开族人详情"}">${expanded ? "▴" : "▾"}</button>
    </div>
    <div class="mMeta" title="${esc(meta)}">${esc(meta)}</div>
    <div class="mActions">${actBtns}</div>
    ${more}
  </div>`;
}

function renderMembers(): void {
  const st = state!;
  const alive = aliveMembers(st);
  const el = $("members");
  // 成员面板展开时自动压缩场景，让首屏能看到完整卡片
  scene?.setCompact(tribeOpen);
  const hint = $("tribeHint");
  const count = $("tribeCount");
  const chev = $("tribeChev");
  $("tribeToggle")?.setAttribute("aria-expanded", String(tribeOpen));
  el.classList.toggle("hidden", !tribeOpen);
  if (count) count.textContent = String(alive.length);
  if (chev) chev.textContent = tribeOpen ? "▴" : "▾";
  if (st.phase !== "allocation") {
    el.innerHTML = `<div class="panel smallNote">本局已经结束。点击下方按钮开始新游戏或返回主菜单。</div>`;
    if (hint) hint.textContent = tribeOpen ? "本局已经结束" : "";
    return;
  }
  el.innerHTML = alive.map((m) => memberCard(m, st)).join("");
  el.querySelectorAll<HTMLButtonElement>("[data-act]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state) return;
      const m = findMember(state, Number(btn.dataset.id));
      if (!m || !m.alive) return;
      const act = btn.dataset.act as Action;
      if (m.age < 8 && act !== "rest") return;
      m.assigned = act;
      if (act !== "hunt") m.abortHunt = false;
      selectedId = m.id;
      scene?.setSelected(m.id);
      sfx("assign");
      saveGame(state);
      renderMembers();
      renderSide();
      renderBottom();
    });
  });
  el.querySelectorAll<HTMLButtonElement>("[data-abort]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state) return;
      const m = findMember(state, Number(btn.dataset.abort));
      if (!m) return;
      m.abortHunt = !m.abortHunt;
      sfx("click");
      saveGame(state);
      renderMembers();
      renderBottom();
    });
  });
  el.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!state) return;
      const m = findMember(state, Number(btn.dataset.copy));
      if (!m || !m.alive) return;
      copyActionToAll(m);
    });
  });
  el.querySelectorAll<HTMLButtonElement>("[data-avatar]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.dataset.avatar);
      selectedId = id;
      scene?.setSelected(id);
      renderMembers();
      openMemberDetail(id);
    });
  });
  el.querySelectorAll<HTMLButtonElement>("[data-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = Number(btn.dataset.toggle);
      selectedId = selectedId === id ? null : id;
      scene?.setSelected(selectedId);
      sfx("click");
      renderMembers();
    });
  });
  if (hint) hint.textContent = tribeOpen ? `共 ${alive.length} 人 · 点 ▾ 看族人详情` : `共 ${alive.length} 人 · 点此展开分配行动`;
}

/* ------------------------------------------------------------------ */
/* 行动分配辅助                                                        */
/* ------------------------------------------------------------------ */

function copyActionToAll(src: Member): void {
  if (!state) return;
  for (const m of aliveMembers(state)) {
    if (m.age < 8) {
      m.assigned = "rest";
      m.abortHunt = false;
      continue;
    }
    m.assigned = src.assigned;
    m.abortHunt = src.assigned === "hunt" ? src.abortHunt : false;
  }
  selectedId = src.id;
  scene?.setSelected(src.id);
  sfx("assign");
  saveGame(state);
  renderMembers();
  renderBottom();
  toast(`同工种分配：所有成年族人都改为「${ACTION_MAP[src.assigned].name}」${src.assigned === "hunt" && src.abortHunt ? "（终止狩猎）" : ""}`);
}

function assignAll(act: Action): void {
  if (!state) return;
  for (const m of aliveMembers(state)) {
    if (m.age < 8) {
      m.assigned = "rest";
      m.abortHunt = false;
      continue;
    }
    m.assigned = act;
    m.abortHunt = false;
  }
  sfx("assign");
  saveGame(state);
  renderMembers();
  renderBottom();
  toast(`已将成年族人全部安排为「${ACTION_MAP[act].name}」`);
}

function repeatLastPlan(): void {
  if (!state) return;
  const keys = Object.keys(lastPlan);
  if (keys.length === 0) {
    toast("还没有上一季的分配记录");
    return;
  }
  for (const m of aliveMembers(state)) {
    if (m.age < 8) {
      m.assigned = "rest";
      m.abortHunt = false;
      continue;
    }
    const p = lastPlan[m.id];
    if (p) {
      m.assigned = p.action;
      m.abortHunt = p.action === "hunt" ? p.abort : false;
    } else {
      m.assigned = "gather";
      m.abortHunt = false;
    }
  }
  sfx("assign");
  saveGame(state);
  renderMembers();
  renderBottom();
  toast("已沿用上一季的分配（新族人默认采集）");
}

/* ------------------------------------------------------------------ */
/* 渲染：底部操作栏                                                    */
/* ------------------------------------------------------------------ */

function renderBottom(): void {
  const st = state!;
  const el = $("bottomBar");
  if (st.phase === "allocation") {
    const quickItems: { id: Action | "repeat"; icon: string; label: string; title: string }[] = [
      { id: "gather", icon: "🌿", label: "全员采集", title: "所有成年族人改为采集" },
      { id: "hunt", icon: "🏹", label: "全员狩猎", title: "所有成年族人改为狩猎" },
      { id: "craft", icon: "🔨", label: "全员制作", title: "所有成年族人改为制作石器" },
      { id: "rest", icon: "💤", label: "全员休息", title: "所有成年族人改为休息" },
      { id: "repeat", icon: "↩️", label: "沿用上季", title: "按上一季的分配自动安排" },
    ];
    // 底部收成一行：批量分配收进「批量」弹出控件，保留常用入口与「开始结算」
    el.innerHTML = `${quickOpen ? `<div class="quickPop" id="quickPop" role="menu">
        ${quickItems.map((q) => `<button class="btn qBtn" data-quick="${q.id}" title="${esc(q.title)}"><span class="qbIc">${q.icon}</span><span>${q.label}</span></button>`).join("")}
      </div>` : ""}
      <div class="barRow mainRow" id="mainGroup">
        <button class="btn qBtn ${quickOpen ? "active" : ""}" id="btnBatch" aria-expanded="${quickOpen}" title="一键分配全员行动"><span class="qbIc">⚡</span><span>批量</span></button>
        <button class="btn qBtn" id="btnMigrate" title="举族迁徙到相邻地形（本季不生产）"><span class="qbIc">🧭</span><span>迁徙</span></button>
        <button class="btn qBtn" id="btnLog" title="查看全部历史日志"><span class="qbIc">📜</span><span>日志</span></button>
        <button class="btn qBtn" id="btnFamily" title="查看恋人/配偶/父母/子女关系"><span class="qbIc">🌳</span><span>族谱</span></button>
        <button class="btn primary" id="btnSettle">▶ 开始结算</button>
      </div>`;
    $("btnBatch").addEventListener("click", (e) => {
      e.stopPropagation();
      quickOpen = !quickOpen;
      sfx("click");
      renderBottom();
    });
    el.querySelectorAll<HTMLButtonElement>("[data-quick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const q = btn.dataset.quick;
        quickOpen = false;
        if (q === "repeat") repeatLastPlan();
        else assignAll(q as Action);
      });
    });
    $("btnMigrate").addEventListener("click", openMigrate);
    $("btnLog").addEventListener("click", openLog);
    $("btnFamily").addEventListener("click", openFamily);
    $("btnSettle").addEventListener("click", () => {
      sfx("resolve");
      runResolve();
    });
  } else {
    const victory = st.phase === "victory";
    el.innerHTML = `<div class="barRow endRow" id="mainGroup">
      ${!victory && st.prevSnapshot ? `<button class="btn primary" id="btnRetry">↩️ 回到上一季重试</button>` : ""}
      <button class="btn ${victory ? "primary" : "ghost"}" id="btnNew">🔄 ${victory ? "开始新游戏" : "重新开始"}</button>
      <button class="btn ghost" id="btnMenu">🏠 返回主菜单</button>
      ${st.report ? `<button class="btn ghost" id="btnReport">📜 上次报告</button>` : ""}
    </div>`;
    $("btnRetry")?.addEventListener("click", retryPrevSeason);
    $("btnNew").addEventListener("click", startNewGame);
    $("btnMenu").addEventListener("click", () => {
      sfx("click");
      showMenu();
    });
    $("btnReport")?.addEventListener("click", () => {
      if (state?.report) openReport(state.report);
    });
  }
}

/* ------------------------------------------------------------------ */
/* 结算与报告                                                          */
/* ------------------------------------------------------------------ */

function triggerFx(report: SeasonReport): void {
  const map: Record<string, SceneFx> = {
    plague: "plague",
    wildfire: "fire",
    flood: "rain",
    beast: "beast",
    invasion: "beast",
    harvest: "good",
    herd: "good",
    wanderer: "good",
    ice_age: "ice",
    ice_age_end: "good",
    migrate: "good",
    shield: "pray",
  };
  let n = 0;
  for (const ev of report.events) {
    if (n >= 2) break;
    let fx: SceneFx | undefined;
    if (ev.id.startsWith("tech_")) fx = "tech";
    else if (ev.id.startsWith("era_")) fx = "era";
    else fx = map[ev.id];
    if (fx) {
      scene?.fx(fx);
      n++;
    }
  }
  const birth = report.sections.find((s) => s.key === "birth");
  if (n === 0 && birth?.lines.some((l) => l.startsWith("👶"))) scene?.fx("good");
}

function playReportSound(): void {
  const st = state!;
  if (st.phase === "victory") return sfx("win");
  if (st.phase === "gameover") return sfx("lose");
  const ev = st.report?.events ?? [];
  if (ev.some((e) => e.id.startsWith("tech_") || e.id.startsWith("era_"))) sfx("tech");
  else if (ev.some((e) => e.kind === "disaster")) sfx("event");
  else if (st.report?.sections.find((s) => s.key === "birth")?.lines.some((l) => l.startsWith("👶"))) sfx("birth");
}

function runResolve(): void {
  if (!state || state.phase !== "allocation") return;
  lastPlan = {};
  for (const m of aliveMembers(state)) lastPlan[m.id] = { action: m.assigned, abort: m.abortHunt };
  const before = { food: state.food, tools: state.tools, pop: countAlive(state), avg: avgBrain(state), techs: state.techs.length };
  const report = resolveSeason(state);
  const summary: ReportSummary = {
    foodDelta: Math.round((state.food - before.food) * 10) / 10,
    toolsDelta: state.tools - before.tools,
    popDelta: countAlive(state) - before.pop,
    brainDelta: avgBrain(state) - before.avg,
    techsGained: state.techs.length - before.techs,
  };
  report.summary = summary;
  saveGame(state);
  if (selectedId != null && !state.members.some((m) => m.id === selectedId && m.alive)) selectedId = null;
  renderAll();
  triggerFx(report);
  playReportSound();
  openReport(report);
}

function outcomeHtml(st: GameState): string {
  const o = st.outcome;
  if (!o) return "";
  if (o.victory) {
    const stats = `用时 ${(o.years ?? 0).toFixed(1)} 年 · 出生 ${st.stats.births} 人 · 离世 ${st.stats.deaths} 人 · 掠夺成功 ${st.stats.raidsWon} 次 · 祈祷 ${st.stats.prayers} 次 · 历经灾害 ${st.stats.disasters} 次`;
    return `<div class="outcome victory">
      <div class="maskBig">${o.icon ?? "🏆"}</div>
      <div class="outcomeTitle">${o.icon ?? "🏆"} 过关！获得【${esc(o.gradeName ?? "")}】</div>
      <div class="eventDesc">${esc(o.reason)}</div>
      <div class="eventDetail">用时约 ${(o.years ?? 0).toFixed(2)} 年 · 当前时代：${esc(ERAS[st.era]?.name ?? "")}</div>
      <div class="eventDesc" style="margin-top:5px">${esc(o.desc ?? "")}</div>
      <div class="eventHint">${esc(stats)}</div>
    </div>`;
  }
  return `<div class="outcome defeat">
    <div class="outcomeTitle">💀 部落覆灭</div>
    <div class="eventDesc">${esc(o.reason)}</div>
    <div class="eventHint">别灰心——可以回到上一季，重新分配行动后再试一次。</div>
  </div>`;
}

function familyBlock(st: GameState): string {
  const rows: string[] = [];
  const nameOf = (id: number): string => findMember(st, id)?.name ?? "？";
  for (const m of st.members) {
    if (m.loverId == null || m.id > m.loverId) continue;
    const other = findMember(st, m.loverId);
    if (!other) continue;
    const kids = m.childIds
      .map((id) => findMember(st, id))
      .filter((c): c is Member => !!c && c.parentIds.includes(other.id))
      .map((c) => c.name);
    const aliveTag = m.alive && other.alive ? "" : "（一方或双方已故）";
    rows.push(`<div class="familyCard"><h4>💕 ${esc(m.name)} × ${esc(other.name)} ${aliveTag}</h4><div class="dim">${m.spouseId === other.id ? "配偶" : "恋人"} · 子女：${kids.length ? kids.map(esc).join("、") : "暂无"}</div></div>`);
  }
  void nameOf;
  return rows.join("");
}

/** 只有一句“无事发生”的分区，收进页面底部的一行小字，避免报告被占位内容拉长 */
const QUIET_REPORT_LINES = new Set([
  "本季没有新的恋情或身孕。",
  "本季没有新的发明。",
  "本季风平浪静，没有灾害发生。",
  "本季无人离世。",
]);

function summaryHtml(sum: ReportSummary | undefined): string {
  if (!sum) return "";
  const cell = (label: string, delta: number, unit = "") => {
    const cls = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
    const num = delta > 0 ? `+${delta}${unit}` : delta < 0 ? `${delta}${unit}` : `±0${unit}`;
    return `<div class="rsCell"><span>${label}</span><b class="rsDelta ${cls}">${num}</b></div>`;
  };
  return `<div class="reportSummary" aria-label="本季净变化">
    ${cell("🍖 食物", sum.foodDelta)}
    ${cell("🔨 石器", sum.toolsDelta)}
    ${cell("👥 人口", sum.popDelta)}
    ${cell("🧠 脑容量", sum.brainDelta)}
    ${cell("💡 新发明", sum.techsGained)}
  </div>`;
}

function openReport(report: SeasonReport): void {
  const st = state!;
  const victory = st.phase === "victory";
  const over = st.phase === "gameover";
  const cards = report.events
    .map(
      (ev: EventCard) => `<div class="eventCard ${ev.kind}">
        <div class="eIcon">${ev.icon}</div>
        <div>
          <div class="eventName">${esc(ev.name)}</div>
          <div class="eventDesc">${esc(ev.desc)}</div>
          ${ev.detail ? `<div class="eventDetail">${esc(ev.detail)}</div>` : ""}
          ${ev.hint ? `<div class="eventHint">💡 ${esc(ev.hint)}</div>` : ""}
        </div>
      </div>`,
    )
    .join("");
  const allSections = report.sections.filter((s) => s.lines.length > 0);
  const isQuiet = (s: { lines: string[] }) => s.lines.length === 1 && QUIET_REPORT_LINES.has(s.lines[0]);
  const quietSections = allSections.filter(isQuiet);
  const sections = allSections
    .filter((s) => !isQuiet(s))
    .map((s) => `<div class="rSection"><div class="rTitle">${s.icon} ${esc(s.title)}</div><ul class="rLines">${s.lines.map((l) => `<li class="rLine">${esc(l)}</li>`).join("")}</ul></div>`)
    .join("");
  const quietHtml = quietSections.length
    ? `<div class="reportQuiet"><span>✅ 本季其他方面平稳</span><small>${quietSections.map((s) => esc(s.title)).join("、")}：无新变化</small></div>`
    : "";
  const fam = (victory || over) && familyBlock(st) ? `<div class="rSection"><div class="rTitle">💕 部落伴侣</div><div class="modalBody" style="padding:8px"><div class="familyGrid">${familyBlock(st)}</div></div></div>` : "";
  const html = `${outcomeHtml(st)}${victory || over ? "" : summaryHtml(report.summary)}${cards ? `<div class="eventsRow">${cards}</div>` : ""}${sections}${quietHtml}${fam}`;
  const actions: ModalAction[] = victory
    ? [
        { id: "new", label: "🔄 开始新游戏", kind: "primary" },
        { id: "menu", label: "🏠 返回主菜单", kind: "ghost" },
      ]
    : over
      ? [
          ...(st.prevSnapshot ? [{ id: "retry", label: "↩️ 回到上一季重试", kind: "primary" as const }] : []),
          { id: "new", label: "🔄 重新开始", kind: "ghost" },
          { id: "menu", label: "🏠 返回主菜单", kind: "ghost" },
        ]
      : [{ id: "next", label: "✅ 进入下一季", kind: "green" }];

  openModal({
    title: `📜 第${report.year}年 ${seasonLabel(report.season)}季 · 结算报告`,
    html,
    actions,
    closable: !(victory || over),
    onClose: () => {
      if (state && state.phase === "allocation") renderAll();
    },
    onAction: (id) => {
      if (id === "next") {
        closeModal();
        renderAll();
        if (state?.phase === "allocation") {
          const adv = tribeAdvice(state);
          if (adv.level === "danger") toast(adv.text, 3000);
        }
      } else if (id === "retry") {
        retryPrevSeason();
      } else if (id === "new") {
        startNewGame();
      } else if (id === "menu") {
        closeModal();
        showMenu();
      }
    },
  });
}

function retryPrevSeason(): void {
  if (!state?.prevSnapshot) {
    toast("没有可用的快照");
    return;
  }
  const snap = restoreSnapshot(state.prevSnapshot);
  if (!snap) {
    toast("快照损坏，无法重试");
    return;
  }
  snap.settings = state.settings;
  snap.prevSnapshot = null;
  snap.report = null;
  snap.outcome = null;
  snap.phase = "allocation";
  state = snap;
  selectedId = null;
  saveGame(state);
  closeModal();
  renderAll();
  sfx("resolve");
  toast(`时光倒流——回到第 ${state.year} 年 ${seasonLabel(state.season)}季，重新分配行动吧`, 3200);
}

/* ------------------------------------------------------------------ */
/* 迁徙 / 日志 / 族谱 / 详情 / 说明 / 设置                              */
/* ------------------------------------------------------------------ */

function openMigrate(): void {
  if (!state) return;
  const st = state;
  const from = getTerrain(st.terrainId);
  const rows = from.links
    .map((link) => {
      const target = getTerrain(link.to);
      const check = migrationCheck(st, link.to);
      const current = st.pendingMigration === link.to;
      const evidence = link.sea ? "🛶 需木筏渡海" : "🚶 陆路";
      return `<div class="familyCard" style="display:flex;gap:10px;align-items:center;justify-content:space-between">
        <div style="flex:1;min-width:0">
          <h4>${target.icon} ${esc(target.name)} <span class="dim">· ${evidence}</span></h4>
          <div class="dim">${esc(target.desc)}</div>
          <div class="dim" style="margin-top:3px">采集×${target.gatherMult} 狩猎×${target.huntMult}${target.coldImmune ? " · 冰河期免灾" : ""}</div>
          ${check.ok ? "" : `<div class="eventHint" style="margin-top:3px">⚠️ ${esc(check.reason)}</div>`}
        </div>
        <button class="btn small ${current ? "primary" : ""}" data-mig="${link.to}" ${check.ok ? "" : "disabled"}>${current ? "已选择" : "迁徙至此"}</button>
      </div>`;
    })
    .join("");
  const note = `迁徙会消耗 ${4} 份食物，本季全体族人赶路、不进行生产，仍然要消耗食物。渡海需要先在${getTerrain("beach").name}休息发明【木筏】。`;
  openModal({
    title: "🧭 部落迁徙",
    html: `<p class="smallNote" style="margin-top:0;margin-bottom:8px">当前地形：${from.icon} ${esc(from.name)}。${esc(note)}</p>
      <div style="display:flex;flex-direction:column;gap:8px">${rows}</div>
      ${st.pendingMigration ? `<p class="eventHint" style="margin-bottom:0">当前已选择本季迁徙至 <b>${esc(getTerrain(st.pendingMigration).name)}</b>，可以点击下方按钮取消。</p>` : ""}`,
    actions: [
      ...(st.pendingMigration ? [{ id: "cancel", label: "取消本季迁徙", kind: "ghost" as const }] : []),
      { id: "close", label: "关闭", kind: "ghost" },
    ],
    onMount: (root) => {
      root.querySelectorAll<HTMLButtonElement>("[data-mig]").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (!state) return;
          const to = btn.dataset.mig!;
          state.pendingMigration = to;
          sfx("assign");
          saveGame(state);
          closeModal();
          renderAll();
          toast(`本季将举族迁徙至${getTerrain(to).name}，点击「开始结算」出发`);
        });
      });
    },
    onAction: (id) => {
      if (id === "cancel" && state) {
        state.pendingMigration = null;
        saveGame(state);
        closeModal();
        renderAll();
        toast("已取消迁徙");
      } else closeModal();
    },
  });
}

const LOG_KIND_CLASS: Record<string, string> = {
  good: "k-good",
  bad: "k-bad",
  event: "k-event",
  death: "k-death",
  tech: "k-tech",
  birth: "k-birth",
  era: "k-era",
  prayer: "k-prayer",
  combat: "k-combat",
  info: "k-info",
};

function openLog(): void {
  if (!state) return;
  const st = state;
  const items = st.history
    .slice(-400)
    .reverse()
    .map((e: LogEntry) => `<div class="logItem ${LOG_KIND_CLASS[e.kind] ?? ""}"><span class="lt">Y${e.year}·${seasonLabel(e.season)}</span>${esc(e.text)}</div>`)
    .join("");
  openModal({
    title: `📜 部落日志（共 ${st.history.length} 条，最新在前）`,
    html: `<div class="logList">${items || `<p class="smallNote">还没有日志。</div>`}</div>`,
    actions: [{ id: "close", label: "关闭", kind: "ghost" }],
    onAction: () => closeModal(),
  });
}

function openFamily(): void {
  if (!state) return;
  const st = state;
  const nameOf = (id: number): string => {
    const m = findMember(st, id);
    if (!m) return "？";
    return m.alive ? m.name : `${m.name}（已故）`;
  };
  const cards = st.members
    .slice()
    .sort((a, b) => Number(b.alive) - Number(a.alive) || b.id - a.id)
    .slice(0, 80)
    .map((m) => {
      const lover = m.loverId != null ? findMember(st, m.loverId) : undefined;
      const parents = m.parentIds.length ? m.parentIds.map(nameOf).join("、") : "未知";
      const kids = m.childIds.length ? m.childIds.map(nameOf).join("、") : "无";
      const rel = lover ? `${lover.name}${m.spouseId === lover.id ? "（配偶）" : "（恋人）"}` : m.albino ? "白子不可婚育" : m.age < 8 ? "未成年" : "单身";
      return `<div class="familyCard">
        <h4>${m.alive ? "" : "🕯️ "}${esc(m.name)} <span class="dim">${genderSign(m)} ${m.age}岁${m.alive ? "" : " · 已故"}</span></h4>
        <div>伴侣：${esc(rel)}</div>
        <div class="dim">父母：${esc(parents)}</div>
        <div class="dim">子女：${esc(kids)}</div>
      </div>`;
    })
    .join("");
  const coupleBlock = familyBlock(st);
  openModal({
    title: "🌳 族谱关系",
    html: `${coupleBlock ? `<div class="rTitle" style="border-radius:10px;border:1px solid var(--line);margin-bottom:8px">💕 伴侣一览</div><div class="familyGrid" style="margin-bottom:12px">${coupleBlock}</div>` : ""}
      <div class="rTitle" style="border-radius:10px;border:1px solid var(--line);margin-bottom:8px">👪 全部族人</div>
      <div class="familyGrid">${cards}</div>`,
    actions: [{ id: "close", label: "关闭", kind: "ghost" }],
    onAction: () => closeModal(),
  });
}

function openMemberDetail(id: number): void {
  if (!state) return;
  const st = state;
  const m = findMember(st, id);
  if (!m) return;
  const nameOf = (mid: number): string => {
    const x = findMember(st, mid);
    if (!x) return "？";
    return x.alive ? x.name : `${x.name}（已故）`;
  };
  const isLeader = st.leaderId === m.id;
  const lover = m.loverId != null ? findMember(st, m.loverId) : undefined;
  const tags = [
    isLeader ? "👑 族长" : "",
    m.albino ? "白子" : "",
    m.pregnant ? `怀孕（${m.pregnant.seasonsLeft} 季后分娩）` : "",
    m.health === "injured" ? "受伤" : m.health === "sick" ? "生病" : "健康",
  ]
    .filter(Boolean)
    .join(" · ");
  const bar = (key: keyof typeof SKILL_NAMES) => {
    const v = m.skills[key];
    return `<div class="skillBar"><span>${SKILL_NAMES[key]}</span><div class="track"><div class="fill" style="width:${v}%"></div></div><b>${v}</b></div>`;
  };
  const gather = gatherBaseYield(st, m);
  const html = `<div class="detailTop">
      <div class="avatar">${avatarSvg(m, isLeader)}</div>
      <div>
        <div class="mName" style="font-size:19px">${esc(m.name)} <span class="dim" style="font-size:13px;color:var(--muted)">${genderSign(m)} ${m.age}岁 · Lv.${levelOf(m)}</span></div>
        <div class="eventDetail">${esc(tags || "健康")}</div>
        <div class="smallNote">出生于第 ${m.bornYear} 年 · 预计寿命 ${m.lifespan} 岁</div>
      </div>
    </div>
    <div class="detailGrid">
      <div><span>脑容量：</span><b>${m.brain}cc</b> / 潜力 ${m.potential}cc</div>
      <div><span>状态：</span>${healthText(m)}</div>
      <div><span>伴侣：</span>${lover ? `${esc(lover.name)}${m.spouseId === lover.id ? "（配偶）" : "（恋人）"}` : m.albino ? "白子不可婚育" : "无"}</div>
      <div><span>父母：</span>${m.parentIds.length ? m.parentIds.map(nameOf).map(esc).join("、") : "未知"}</div>
      <div><span>子女：</span>${m.childIds.length ? m.childIds.map(nameOf).map(esc).join("、") : "无"}</div>
      <div><span>采集基础产出：</span>${gather} 份/次</div>
    </div>
    <div>${bar("gather")}${bar("hunt")}${bar("craft")}${bar("lead")}</div>
    <p class="smallNote" style="margin-bottom:0">生育年龄 8–22 岁；恋人双方一起「休息」且气温不太冷时可怀孕。技能 10/20/40/70 可猎兔/鹿/象/虎。</p>`;
  openModal({
    title: `👤 族人详情 · ${esc(m.name)}`,
    narrow: true,
    html,
    actions: [{ id: "close", label: "关闭", kind: "ghost" }],
    onAction: () => closeModal(),
  });
}

function openHelp(): void {
  const html = `<div class="doc">
    <h3>🎯 目标</h3>
    <p>带领部落从【猿人时代】进入【能人时代】（平均脑容量 ${ERAS[1].threshold}cc），再踏入【智人时代】（${ERAS[2].threshold}cc）即可过关。用时越短，评价面具越高级：🥇 金色面具（≤${RATING.grades[0].maxYears}年）、🥈 银色面具（≤${RATING.grades[1].maxYears}年）、🥉 铜色面具。</p>
    <h3>🔄 回合流程</h3>
    <p>以“季”为回合（春→夏→秋→冬）。每季分两步：<b>分配阶段</b>为每位族人选择行动，点击「开始结算」进入<b>结算阶段</b>。结算顺序：资源产出 → 食物消耗 → 生育判定 → 科技/发明判定 → 灾害/随机事件 → 寿命与死亡 → 时代进度 → 自动存档。</p>
    <h3>🧑‍🤝‍🧑 族人</h3>
    <ul>
      <li>每季每人消耗 1 份食物；人口健康区间 7–9 人，上限默认 16。</li>
      <li>技能：🌿采集 🏹狩猎 🔨制作 👑领导；等级由四项技能总和决定。</li>
      <li>年龄 8–22 岁的女性可生育；到寿命上限会寿终正寝（猎人平均寿命更短）。</li>
      <li>8 岁以下的孩子只能休息。</li>
      <li>受伤：产出减半、无法狩猎/掠夺；生病：产出减半、不休息可能病情加重。安排💤休息可恢复。</li>
    </ul>
    <h3>🎬 行动</h3>
    <ul>
      <li><b>🌿采集</b>：稳定安全。基础 1 份（采集≥40 为 2 份），发明容器后一次 3 份。</li>
      <li><b>🏹狩猎</b>：需要石器。狩猎技能 10/20/40/70 可猎兔(2)/鹿(4)/象(8)/虎(12) 份肉，收益高但会受伤甚至死亡。勾选「✋终止狩猎」只积累经验，不捕猎、不冒险。</li>
      <li><b>🔨制作</b>：产出石器（技能 30/60/90/99 分别 2/3/4/5 件）并提升工具熟练度，同时锻炼领导力（族长由最高领导力者担任）。</li>
      <li><b>💤休息</b>：恢复伤病；触发科技发明；单身异性一起休息可成为恋人；恋人同季休息可备孕。</li>
      <li><b>⚔️掠夺</b>：靠队伍人数、狩猎/领导力与石器储量与异族拼战力，胜则抢粮，败则伤亡。</li>
      <li><b>🧭迁徙</b>：全族搬到相邻地形（海滩↔绿洲需木筏），消耗 4 份食物且当季不生产。</li>
    </ul>
    <h3>👶 恋爱与生育</h3>
    <ul>
      <li>两个无恋人的异性（8 岁以上）一起休息可成为恋人；等级差 0–3、脑容量接近、属性相似成功率更高。</li>
      <li>恋人双方同季休息且气温不太冷时可怀孕（冬季 -2°C 需有火取暖）。语言使怀孕率 +15%，曾生育过的配对再次成功率更高。</li>
      <li>怀孕 3 季后分娩。满员时新生儿出生前会有一名成年人自动迁离部落。</li>
      <li>白子猿人：低概率出生，四项技能中必有一项直接 99，狩猎/制作极强；但不能恋爱、不能生育，寿命很短。</li>
      <li>孩子每年长脑容量与技能；新生儿潜力取决于父母潜力与已有科技，科技越多、时代越靠后，后代脑容量越高。</li>
    </ul>
    <h3>💡 科技（行为触发 + 休息结算）</h3>
    <ul>
      ${TECHS.map((t) => `<li>${t.icon} <b>${t.name}</b>：${t.effect}（${techHint(t)}）</li>`).join("")}
    </ul>
    <h3>⚡ 灾害与事件</h3>
    <ul>
      <li>🧊 <b>冰河期</b>：第 3–6 年的冬天可能降临，持续 3–4 年。非绿洲地形产出大减，没有火时冬季会冻死人。可以靠储备、锋利石器、掠夺度日，或迁徙到沙漠绿洲（资源丰富、免灾）。</li>
      <li>🦠 <b>瘟疫</b>：储备一年以上的食物（≥ 人口×4）可减轻病情，多安排休息。</li>
      <li>🔥 <b>火灾</b>：掌握火可大幅减少损失；没有火时有机会因祸得福领悟火。</li>
      <li>🌊 <b>洪水</b>、🐺 <b>野兽袭击</b>、⚔️ <b>异族入侵</b>、🥀 <b>饥荒</b>：石器储备与狩猎/领导力越高越安全。</li>
      <li>🌾 丰收、🦌 兽群、🚶 流浪者加入：好事件带来食物或新族人。</li>
    </ul>
    <h3>🙏 族长祈祷</h3>
    <p>族长可消耗 2 年寿命祈祷，冷却 ${PRAYER.cooldownSeasons} 季。随机效果：🍖猎物丰产 / ✨天赐属性 / 🕊️消灾解厄 / 💚治愈伤痛 / 💀反噬减寿。</p>
    <h3>💀 失败与重试</h3>
    <p>全族死亡，或食物归零且没有能劳作的成年人即失败。失败后可以「回到上一季重试」，重新分配那一季的行动。过关后可以开始新游戏（不继承旧局）。</p>
  </div>`;
  openModal({
    title: "📖 玩法说明",
    html,
    actions: [{ id: "close", label: "知道了", kind: "primary" }],
    onAction: () => closeModal(),
  });
}

function openSettings(): void {
  const draft: GameSettings = { ...settings };
  const caps = [8, 12, 16, 20, 24];
  const html = `<div class="doc">
    <div class="field"><div>🔊 音效<small>首次点击屏幕后才会发声</small></div><button class="switch ${draft.sound ? "on" : ""}" id="setSound" aria-label="音效开关"></button></div>
    <div class="field"><div>👥 人口上限<small>默认 16；对新开始的游戏生效</small></div><select id="setCap">${caps.map((c) => `<option value="${c}" ${c === draft.popCap ? "selected" : ""}>${c} 人</option>`).join("")}</select></div>
    <p class="smallNote">存档会自动保存在本机（localStorage / 微信小游戏本地存储），版本升级时通过版本号字段兼容。</p>
  </div>`;
  openModal({
    title: "⚙️ 设置",
    narrow: true,
    html,
    actions: [
      { id: "cancel", label: "取消", kind: "ghost" },
      { id: "save", label: "保存设置", kind: "primary" },
    ],
    onMount: (root) => {
      const sw = root.querySelector<HTMLButtonElement>("#setSound");
      sw?.addEventListener("click", () => {
        draft.sound = !draft.sound;
        sw.classList.toggle("on", draft.sound);
        sfx("click");
      });
      root.querySelector<HTMLSelectElement>("#setCap")?.addEventListener("change", (e) => {
        draft.popCap = Number((e.target as HTMLSelectElement).value);
      });
    },
    onAction: (id) => {
      if (id === "save") {
        settings = { ...draft };
        saveSettings(settings);
        setSoundEnabled(settings.sound);
        if (state) {
          state.settings.sound = settings.sound;
          saveGame(state);
        }
        closeModal();
        toast("设置已保存");
        if (!state) showMenu();
      } else closeModal();
    },
  });
}

/* ------------------------------------------------------------------ */
/* 总渲染与启动                                                        */
/* ------------------------------------------------------------------ */

function renderAll(): void {
  if (!state) return;
  if (selectedId != null) {
    const sel = state.members.find((m) => m.id === selectedId && m.alive);
    if (!sel) selectedId = null;
  }
  scene?.setState(state);
  scene?.setSelected(selectedId);
  scene?.setCompact(tribeOpen);
  renderTop();
  renderSide();
  renderMembers();
  renderBottom();
  setSoundEnabled(state.settings.sound ?? settings.sound);
}

export function boot(): void {
  setSoundEnabled(settings.sound);
  const app = document.getElementById("app")!;
  app.innerHTML = `
    <div id="game" class="screen">
      <header id="topbar">
        <div class="topRow">
          <div class="brand">🦍 猿人时代</div>
          <div class="topBtns">
            <button class="iconBtn" id="btnHelpTop" title="玩法说明" aria-label="玩法说明">📖</button>
            <button class="iconBtn" id="btnSettingsTop" title="设置" aria-label="设置">⚙️</button>
            <button class="iconBtn" id="btnMenuTop" title="返回主菜单（进度自动保存）" aria-label="返回主菜单">🏠</button>
          </div>
        </div>
        <div id="stats"></div>
        <div id="envPop"></div>
      </header>
      <div id="advice" class="ok"></div>
      <div id="stage">
        <section id="sceneBox">
          <canvas id="scene" aria-label="部落场景"></canvas>
          <div id="sceneTip">点击场景中的族人可选中</div>
        </section>
        <aside id="sidePanel"></aside>
      </div>
      <section id="tribeArea">
        <div class="sectionHead">
          <button class="sectionToggle" id="tribeToggle" aria-expanded="false" title="展开/收起部落成员">
            <span class="sectionTitle">👥 部落成员 <b class="sectionCount" id="tribeCount">0</b></span>
            <span class="hint" id="tribeHint"></span>
            <span class="chev" id="tribeChev">▾</span>
          </button>
        </div>
        <div id="members" class="hidden"></div>
      </section>
      <footer id="bottomBar"></footer>
    </div>
    <div id="overlay" class="modalLayer hidden"></div>
    <div id="menuLayer" class="hidden"></div>
    <div id="toast"></div>`;

  const canvas = document.getElementById("scene") as HTMLCanvasElement | null;
  if (canvas) {
    scene = new Scene(canvas);
    scene.onSelect = (id) => {
      selectedId = id;
      tribeOpen = true;
      scene?.setCompact(true);
      sfx("click");
      renderMembers();
      renderBottom();
    };
  }
  $("tribeToggle").addEventListener("click", () => {
    if (!state) return;
    tribeOpen = !tribeOpen;
    sfx("click");
    renderMembers();
  });
  $("btnHelpTop").addEventListener("click", () => {
    sfx("click");
    openHelp();
  });
  $("btnSettingsTop").addEventListener("click", () => {
    sfx("click");
    openSettings();
  });
  $("btnMenuTop").addEventListener("click", () => {
    sfx("click");
    if (state) saveGame(state);
    showMenu();
    toast("进度已自动保存，可在「继续游戏」中恢复");
  });
  // 点击空白处关闭顶栏/底栏的弹出控件
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (envOpen && !target.closest("#envPop")) {
      envOpen = false;
      if (state) renderTop();
    }
    if (quickOpen && !target.closest("#quickPop")) {
      quickOpen = false;
      if (state) renderBottom();
    }
  });
  showMenu();

  // 开发环境调试入口（仅本地调试/自动化冒烟测试使用，生产构建不包含）
  const env = (import.meta as unknown as { env?: { DEV?: boolean } }).env;
  if (env?.DEV) {
    (window as unknown as Record<string, unknown>).__apeMan = {
      getState: () => state,
      setState: (s: GameState | null) => {
        state = s;
        selectedId = null;
        hideMenu();
        renderAll();
      },
      renderAll: () => renderAll(),
    };
  }
}

/** 供调试或测试使用 */
export function getStateForDebug(): GameState | null {
  return state;
}

/** 让 UI 模块知道把上一份分配保存在内存里 */
export function getDefaultPopCap(): number {
  return TERRAINS.length > 0 ? 16 : 16;
}
