import "./style.css";
import { boot } from "./ui/ui";

function start(): void {
  try {
    boot();
  } catch (err) {
    console.error("[猿人时代] 启动失败", err);
    const app = document.getElementById("app");
    if (app) {
      app.innerHTML = `<div style="padding:40px 20px;text-align:center;color:#f4e9d8;font-family:system-ui,'Microsoft YaHei',sans-serif">
        <h1 style="color:#ffd166">🦍 猿人时代</h1>
        <p>游戏启动失败，请刷新页面重试。</p>
        <pre style="white-space:pre-wrap;color:#ffb3a8;font-size:12px">${String((err as Error)?.message ?? err)}</pre>
      </div>`;
    }
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
