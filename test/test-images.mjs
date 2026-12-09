// AlRahma GitHub Pages build — image tests.
// Every section must have its own image: login, dashboard, monthly
// inventory, workers/sections, partners, expenses, and the bot itself.
// Company cards fall back to a field-based default image when no logo
// was uploaded. Run: node --test test/test-images.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { IMG, COMPANY_AVATARS, hero, companyImg } from '../js/images.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imgPath = (rel) => path.join(ROOT, rel);

function isImage(buf) {
  if (buf.length < 12) return false;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // WebP: RIFF....WEBP
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return true;
  return false;
}

test('all section + bot + company-avatar image files exist and are real images', () => {
  const all = [...Object.values(IMG), ...COMPANY_AVATARS];
  assert.equal(new Set(all).size, all.length, 'image paths must be unique');
  for (const rel of all) {
    const buf = fs.readFileSync(imgPath(rel));
    assert.ok(buf.length > 5000, `${rel} is suspiciously small (${buf.length} bytes)`);
    assert.ok(isImage(buf), `${rel} is not a valid JPEG/WebP image`);
  }
});

test('hero() renders the photo, title, subtitle and a load-failure fallback', () => {
  const html = hero(IMG.dashboard, 'العنوان', 'الوصف');
  assert.match(html, /class="hero"/);
  assert.match(html, new RegExp(`src="${IMG.dashboard.replace(/\./g, '\\.')}"`));
  assert.match(html, /العنوان/);
  assert.match(html, /الوصف/);
  // If the photo is missing (images folder not uploaded yet), the <img>
  // hides and the green gradient + title stay — design never breaks.
  assert.match(html, /onerror="this\.style\.display='none'"/);
  assert.match(html, /loading="lazy"/);
  const slim = hero(IMG.inventory, 'الجرد', '', true);
  assert.match(slim, /class="hero slim"/);
});

test('companyImg: uploaded logo always wins', () => {
  const logo = 'data:image/jpeg;base64,AAAA';
  assert.equal(companyImg({ name: 'شركة النسور للأمن', logo_data: logo }), logo);
});

test('companyImg: field-based default images', () => {
  assert.equal(companyImg({ name: 'شركة النسور للأمن' }), 'images/avatar-security.jpg');
  assert.equal(companyImg({ name: 'شركة أمن وحراسة' }), 'images/avatar-security.jpg');
  assert.equal(companyImg({ name: 'شركة النظافة الحديثة' }), 'images/avatar-cleaning.webp');
  assert.equal(companyImg({ name: 'شركة التنظيف' }), 'images/avatar-cleaning.webp');
  assert.equal(companyImg({ name: 'شركة المقاولات العامة' }), 'images/avatar-construction.jpg');
  assert.equal(companyImg({ name: 'شركة البناء والتشييد' }), 'images/avatar-construction.jpg');
  assert.equal(companyImg({ name: 'شركة التوصيل السريع' }), 'images/avatar-logistics.jpg');
  assert.equal(companyImg({ name: 'شركة الشحن' }), 'images/avatar-logistics.jpg');
});

test('companyImg: unknown field falls back deterministically to one of the 4 avatars', () => {
  const a = companyImg({ name: 'شركة النور' });
  const b = companyImg({ name: 'شركة النور' });
  assert.equal(a, b, 'same company must always get the same image');
  assert.ok(COMPANY_AVATARS.includes(a), `${a} is not one of the default avatars`);
  assert.equal(companyImg({ name: '' }), COMPANY_AVATARS[0], 'empty name hashes to the first avatar');
  assert.ok(COMPANY_AVATARS.includes(companyImg({})), 'missing name still gets an avatar');
});

test('every view actually uses its image (wiring, not just files on disk)', () => {
  const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  assert.match(app, /hero\(IMG\.dashboard/);
  assert.match(app, /hero\(IMG\.inventory/);
  assert.match(app, /hero\(IMG\.workers/);
  assert.match(app, /hero\(IMG\.partners/);
  assert.match(app, /hero\(IMG\.expenses/);
  assert.match(app, /IMG\.bot/); // assistant bot profile + bot status modal
  assert.match(app, /companyLogoHTML\(/);
  assert.match(html, /images\/hero-login\.webp/);
  assert.match(css, /\.hero/);
  assert.match(css, /\.bot-profile/);
  assert.match(css, /\.login-hero/);
});

test('every images/* reference in the code resolves to a file that exists', () => {
  const files = ['index.html', 'styles.css', ...fs.readdirSync(path.join(ROOT, 'js')).map((f) => 'js/' + f)];
  const refs = new Set();
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const m of src.matchAll(/images\/[A-Za-z0-9._-]+/g)) refs.add(m[0]);
  }
  assert.ok(refs.size >= 11, `expected at least 11 image references, found ${refs.size}`);
  for (const rel of refs) {
    assert.ok(fs.existsSync(imgPath(rel)), `referenced image missing from repo: ${rel}`);
  }
  // The oversized unused construction backup must not be referenced.
  assert.ok(![...refs].some((r) => r.includes('construction2')), 'unused avatar-construction2.jpg must not be referenced');
});
