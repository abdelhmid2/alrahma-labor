// Telegram bot for AlRahma (شركة الرحمة لتوريد العمالة) — Cloudflare Worker.
// GitHub Pages cannot run a bot, so this webhook runs here (free, no card)
// on the SAME Firestore database as the website.
// Deploy (after the bot token arrives via the secure form):
//   cd telegram-bot
//   npx wrangler secret put TELEGRAM_BOT_TOKEN
//   npx wrangler deploy
//   curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=<WORKER_URL>/webhook"
import { handleAssistant, helpText } from '../js/assistant.js';

const PROJECT_ID = 'wardiyat-allayl';
const SITE_CONFIG_URL = 'https://abdelhmid2.github.io/alrahma-labor/firebase-config.js';

let cachedApiKey = null;
let cachedToken = null;
let cachedTokenAt = 0;

async function getApiKey() {
  if (cachedApiKey) return cachedApiKey;
  const r = await fetch(SITE_CONFIG_URL);
  const t = await r.text();
  const m = t.match(/apiKey:\s*"([^"]+)"/);
  if (!m) throw new Error('Firebase apiKey not found in site config');
  cachedApiKey = m[1];
  return cachedApiKey;
}

async function getIdToken() {
  if (cachedToken && Date.now() - cachedTokenAt < 50 * 60 * 1000) return cachedToken;
  const key = await getApiKey();
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${key}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ returnSecureToken: true }),
  });
  const j = await r.json();
  if (!j.idToken) throw new Error('anonymous sign-in failed');
  cachedToken = j.idToken;
  cachedTokenAt = Date.now();
  return cachedToken;
}

// ---------- Firestore REST ----------
function fromValue(v) {
  if (v === null || v === undefined) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) out[k] = fromValue(val);
    return out;
  }
  return null;
}
function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (Number.isInteger(v)) return { integerValue: String(v) };
  if (typeof v === 'number') return { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if (typeof v === 'object') {
    const fields = {};
    for (const [k, val] of Object.entries(v)) fields[k] = toValue(val);
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}
function docToObj(doc) {
  const out = { id: doc.name.split('/').pop() };
  for (const [k, v] of Object.entries(doc.fields || {})) out[k] = fromValue(v);
  return out;
}

class RestStore {
  async _fetch(path, opts = {}) {
    const token = await getIdToken();
    const r = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${path}`, {
      ...opts,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
    if (r.status === 401) { cachedToken = null; throw new Error('auth expired'); }
    return r;
  }
  async listCollection(name) {
    const r = await this._fetch(`${name}?pageSize=1000`);
    if (!r.ok) throw new Error('firestore list failed: ' + r.status);
    const j = await r.json();
    return (j.documents || []).map(docToObj);
  }
  async listCompanies() { return this.listCollection('alrahma_companies'); }
  async listWorkers() { return this.listCollection('alrahma_workers'); }
  async listExpenses() { return this.listCollection('alrahma_expenses'); }
  async getCompany(id) {
    const all = await this.listCompanies();
    return all.find((c) => String(c.id) === String(id)) || null;
  }
  async getWorker(id) {
    const all = await this.listWorkers();
    return all.find((w) => String(w.id) === String(id)) || null;
  }
  findWorkerByIdPhotoHash(hash) {
    // used only after listWorkers() populated the cache (see below)
    return (this._workers || []).find((w) => w.id_photo_hash && w.id_photo_hash === hash) || null;
  }
  async _cacheWorkers() { this._workers = await this.listWorkers(); }
  async updateCompany(id, fields) { await this._update('alrahma_companies', id, fields); }
  async updateWorker(id, fields) { await this._update('alrahma_workers', id, fields); }
  async _update(collection, id, fields) {
    const body = { fields: {} };
    for (const [k, v] of Object.entries(fields)) body.fields[k] = toValue(v);
    const mask = Object.keys(fields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
    const r = await this._fetch(`${collection}/${encodeURIComponent(String(id))}?${mask}`, {
      method: 'PATCH', body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error('firestore update failed: ' + r.status);
  }
}

// ---------- Telegram ----------
async function telegramSend(token, chatId, text) {
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
  return r.ok;
}
async function telegramGetFileBytes(token, fileId) {
  const r = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
  const j = await r.json().catch(() => ({}));
  const filePath = j?.result?.file_path;
  if (!filePath) return null;
  const fr = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
  if (!fr.ok) return null;
  return new Uint8Array(await fr.arrayBuffer());
}
async function sha256Hex(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const token = env.TELEGRAM_BOT_TOKEN || '';
    if (url.pathname === '/') {
      return new Response('AlRahma Telegram bot — set the webhook to /webhook', { status: 200 });
    }
    if (url.pathname !== '/webhook' || request.method !== 'POST') {
      return new Response('not found', { status: 404 });
    }
    if (!token) return Response.json({ ok: false, error: 'bot token not configured' }, { status: 503 });
    const update = await request.json().catch(() => null);
    if (!update) return Response.json({ ok: true });
    const msg = update.message;
    if (!msg || !msg.chat?.id) return Response.json({ ok: true });
    const chatId = msg.chat.id;
    const store = new RestStore();
    try {
      // Preload workers so the photo-hash lookup works.
      await store._cacheWorkers();
      // The assistant reads lists fresh each call; give it the cached workers
      // through listWorkers by monkey-patching to the cache.
      const cached = store._workers;
      store.listWorkers = async () => cached;
      if (msg.photo && msg.photo.length) {
        const largest = msg.photo[msg.photo.length - 1];
        const bytes = await telegramGetFileBytes(token, largest.file_id);
        if (bytes) {
          const res = await handleAssistant(store, { text: '', photoHash: await sha256Hex(bytes) });
          await telegramSend(token, chatId, res.reply);
        } else {
          await telegramSend(token, chatId, 'مقدرتش أحمل الصورة. ابعتها تاني.');
        }
      } else if (msg.text) {
        const t = msg.text.trim();
        if (t === '/start') {
          await telegramSend(token, chatId, 'أهلاً بيك في بوت شركة الرحمة لتوريد العمالة 👋\n\n' + helpText());
        } else {
          const res = await handleAssistant(store, { text: t });
          await telegramSend(token, chatId, res.reply);
        }
      }
    } catch (e) {
      await telegramSend(token, chatId, 'حصلت مشكلة، جرّب تاني.');
    }
    return Response.json({ ok: true });
  },
};
