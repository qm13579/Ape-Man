import type { Member } from "../game/types";

/** 用 SVG 方块拼一个像素风头像（无外部图片资源） */
export function avatarSvg(m: Member, isLeader: boolean): string {
  const skin = m.albino ? "#f4ece7" : m.age >= 40 ? "#d5a072" : "#dea874";
  const hair = m.albino ? "#ffffff" : m.age >= 40 ? "#d6d2c8" : m.gender === "m" ? "#38281e" : "#5a3322";
  const cloth = m.gender === "m" ? "#7b5a3d" : "#b56a4c";
  const bg = m.albino ? "#4a3b6b" : m.gender === "m" ? "#2c4359" : "#5c2f45";
  const child = m.age < 8;
  const eyeY = 14;
  const mouth = m.health === "sick" ? 21 : 20;
  const crown = isLeader
    ? `<path d="M10 5 L12.5 8 L16 4 L19.5 8 L22 5 L22 9 L10 9 Z" fill="#f2c14e"/>`
    : "";
  return `<svg viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg" class="avatarSvg" aria-hidden="true">
    <rect width="32" height="32" rx="8" fill="${bg}"/>
    <ellipse cx="16" cy="30" rx="10" ry="6" fill="${cloth}"/>
    <rect x="10" y="9" width="12" height="12" rx="4" fill="${skin}"/>
    ${child ? "" : `<path d="M9 12 Q10 5 16 5 Q22 5 23 12 L23 10 Q22 7 16 7 Q10 7 9 10 Z" fill="${hair}"/>`}
    <rect x="8.5" y="11" width="2.5" height="6" rx="1" fill="${hair}"/>
    <rect x="21" y="11" width="2.5" height="6" rx="1" fill="${hair}"/>
    <rect x="12.2" y="${eyeY}" width="1.8" height="2" fill="#1f1510"/>
    <rect x="18" y="${eyeY}" width="1.8" height="2" fill="#1f1510"/>
    <rect x="14.5" y="${mouth}" width="3" height="1" fill="#7a3a2a"/>
    ${crown}
  </svg>`;
}
