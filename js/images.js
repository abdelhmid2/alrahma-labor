// AlRahma — section images (local files in images/, uploaded to the repo).
// Every main part of the system has its own image and design — not just
// icons or colors:
//   login hero, dashboard hero, monthly-inventory hero, workers/sections
//   hero, partners hero, expenses hero, and the bot itself (bot avatar).
// Company cards use their uploaded logo when present; otherwise a default
// image chosen by the company's field (security / cleaning / construction /
// logistics), with a name-hash fallback so every company always has one.
import { normAr } from './store.js';

export const IMG = {
  login: 'images/hero-login.webp',
  dashboard: 'images/hero-dashboard.webp',
  inventory: 'images/hero-inventory.jpg',
  workers: 'images/hero-workers.webp',
  partners: 'images/hero-partners.jpg',
  expenses: 'images/hero-expenses.jpg',
  ads: 'images/hero-ads.jpg',
  bot: 'images/bot-avatar.webp',
};

export const COMPANY_AVATARS = [
  'images/avatar-security.jpg',
  'images/avatar-cleaning.webp',
  'images/avatar-construction.jpg',
  'images/avatar-logistics.jpg',
];

// A banner with a photo and a title on top of it. If the photo fails to
// load (e.g. the images folder was not uploaded yet), the <img> hides and
// the green gradient + title stay, so the design never breaks.
export function hero(img, title, sub, slim) {
  return `<div class="hero${slim ? ' slim' : ''}"><img src="${img}" alt="" loading="lazy" onerror="this.style.display='none'"><div class="hero-cap"><h3>${title}</h3>${sub ? `<p>${sub}</p>` : ''}</div></div>`;
}

export function companyImg(c) {
  if (c && c.logo_data) return c.logo_data;
  const n = normAr((c && c.name) || '');
  if (/امن|حراس|سيكيورتي/.test(n)) return COMPANY_AVATARS[0];
  if (/نظاف|تنظيف/.test(n)) return COMPANY_AVATARS[1];
  if (/مقاول|بناء|انشا|تشييد|عمار/.test(n)) return COMPANY_AVATARS[2];
  if (/توصيل|شحن|لوجست|نقل/.test(n)) return COMPANY_AVATARS[3];
  let h = 0;
  for (const ch of n) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COMPANY_AVATARS[h % COMPANY_AVATARS.length];
}

export function companyLogoHTML(c, cls) {
  return `<img class="${cls || 'company-logo'}" src="${companyImg(c)}" alt="">`;
}
