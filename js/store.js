// AlRahma — Firestore store (GitHub Pages static build).
// Shared database for the whole team: Firebase project wardiyat-allayl.
// Collections: alrahma_companies, alrahma_workers, alrahma_expenses, alrahma_meta.
// The team password is the app-level gate; Firestore anonymous sign-in only
// proves "a real app user". Never write to Code 1 / Code 2 / Code 3 / Israa
// collections — those belong to other projects and are untouched here.

const COL = {
  companies: 'alrahma_companies',
  workers: 'alrahma_workers',
  expenses: 'alrahma_expenses',
  meta: 'alrahma_meta',
  ads: 'alrahma_ads',
  adGroups: 'alrahma_ad_groups',
};

// ---------- base64 helpers (no Buffer in the browser) ----------
function bufToB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function b64ToBuf(b64) {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes.buffer;
}

// ---------- team password (PBKDF2, 120k iterations, SHA-256) ----------
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' }, key, 256);
  return { salt: bufToB64(salt), hash: bufToB64(bits) };
}
export async function verifyPassword(password, saltB64, hashB64) {
  const salt = new Uint8Array(b64ToBuf(saltB64));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' }, key, 256);
  return bufToB64(bits) === hashB64;
}

// ---------- Firebase init ----------
export async function initFirebase() {
  if (typeof firebase === 'undefined') throw new Error('مكتبة Firebase مش محملة — اتأكد إن النت شغال وحدّث الصفحة');
  if (!window.ALRAHMA_FIREBASE_CONFIG) throw new Error('ملف إعدادات Firebase مش موجود');
  if (!firebase.apps.length) firebase.initializeApp(window.ALRAHMA_FIREBASE_CONFIG);
  const auth = firebase.auth();
  const db = firebase.firestore();
  await auth.signInAnonymously();
  return { auth, db };
}

// ---------- Store ----------
export class Store {
  constructor(db) {
    this.db = db;
    this.companies = [];
    this.workers = [];
    this.expenses = [];
    this.ads = [];
    this.adGroups = [];
    this.settings = {};
    this.listeners = new Set();
    this.ready = false;
    this.unsubs = [];
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit() { this.listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } }); }

  // Throws {code:'permission-denied'} when the Firestore rules for the
  // alrahma_* collections are not published yet — the app shows the
  // "database not ready" screen in that case.
  async getAuthDoc() {
    const snap = await this.db.collection(COL.meta).doc('auth').get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }
  async createAuth(username, salt, hash) {
    await this.db.collection(COL.meta).doc('auth').set({
      username, salt, hash, created_at: Date.now(),
    });
  }
  async updateAuth(fields) {
    await this.db.collection(COL.meta).doc('auth').update(fields);
  }

  subscribeAll() {
    this.unsubs = [
      this.db.collection(COL.companies).orderBy('name').onSnapshot(
        (s) => { this.companies = s.docs.map((d) => ({ id: d.id, ...d.data() })); this._emit(); },
        (e) => this._emitError(e)),
      this.db.collection(COL.workers).orderBy('created_at', 'desc').onSnapshot(
        (s) => { this.workers = s.docs.map((d) => ({ id: d.id, ...d.data() })); this._emit(); },
        (e) => this._emitError(e)),
      this.db.collection(COL.expenses).orderBy('date', 'desc').onSnapshot(
        (s) => { this.expenses = s.docs.map((d) => ({ id: d.id, ...d.data() })); this._emit(); },
        (e) => this._emitError(e)),
    ];
    this.ready = true;
  }
  _emitError(e) {
    console.error('Firestore listener error:', e);
    if (this.onFirestoreError) this.onFirestoreError(e);
  }
  unsubscribeAll() { this.unsubs.forEach((u) => { try { u(); } catch {} }); this.unsubs = []; }

  // ---- reads (from the live caches) ----
  listCompanies() { return this.companies.slice(); }
  listWorkers() { return this.workers.slice(); }
  listExpenses() { return this.expenses.slice(); }
  getCompany(id) { return this.companies.find((c) => String(c.id) === String(id)) || null; }
  getWorker(id) { return this.workers.find((w) => String(w.id) === String(id)) || null; }
  findWorkerByIdPhotoHash(hash) {
    return this.workers.find((w) => w.id_photo_hash && w.id_photo_hash === hash) || null;
  }

  // ---- writes ----
  async addCompany(data) {
    const ref = await this.db.collection(COL.companies).add({ ...data, created_at: Date.now() });
    return ref.id;
  }
  async updateCompany(id, fields) {
    await this.db.collection(COL.companies).doc(String(id)).update(fields);
  }
  async deleteCompany(id) {
    await this.db.collection(COL.companies).doc(String(id)).delete();
  }
  async addWorker(data) {
    const ref = await this.db.collection(COL.workers).add({ ...data, created_at: Date.now() });
    return ref.id;
  }
  async updateWorker(id, fields) {
    await this.db.collection(COL.workers).doc(String(id)).update(fields);
  }
  async deleteWorker(id) {
    await this.db.collection(COL.workers).doc(String(id)).delete();
  }
  async addExpense(data) {
    const ref = await this.db.collection(COL.expenses).add({ ...data, created_at: Date.now() });
    return ref.id;
  }
  async updateExpense(id, fields) {
    await this.db.collection(COL.expenses).doc(String(id)).update(fields);
  }
  async deleteExpense(id) {
    await this.db.collection(COL.expenses).doc(String(id)).delete();
  }

  // ---- Facebook Ads (alrahma_ads / alrahma_ad_groups / meta/settings) ----
  // Deliberately one-time reads (get), NOT live listeners: if the new
  // Firestore rules for the ads collections are not published yet, a
  // listener would throw permission-denied and trip the app's global
  // "database not ready" screen. One-time reads fail gracefully instead,
  // and the Ads tab shows a hint to publish the rules.
  async loadAds() {
    const s = await this.db.collection(COL.ads).orderBy('created_at', 'desc').get();
    this.ads = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    return this.ads.slice();
  }
  listAds() { return this.ads.slice(); }
  async addAd(data) {
    const ref = await this.db.collection(COL.ads).add({ ...data, created_at: Date.now() });
    return ref.id;
  }
  async updateAd(id, fields) {
    await this.db.collection(COL.ads).doc(String(id)).update(fields);
  }
  async loadAdGroups() {
    const s = await this.db.collection(COL.adGroups).orderBy('name').get();
    this.adGroups = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    return this.adGroups.slice();
  }
  listAdGroups() { return this.adGroups.slice(); }
  async addAdGroup(name) {
    const ref = await this.db.collection(COL.adGroups).add({ name: (name || '').trim(), created_at: Date.now() });
    return ref.id;
  }
  async deleteAdGroup(id) {
    await this.db.collection(COL.adGroups).doc(String(id)).delete();
  }
  async loadAdsSettings() {
    const snap = await this.db.collection(COL.meta).doc('settings').get();
    this.settings = snap.exists ? snap.data() : {};
    return { ...this.settings };
  }
  getAdsSettings() { return { ...this.settings }; }
  async saveAdsSettings(fields) {
    await this.db.collection(COL.meta).doc('settings').set({ ...fields, updated_at: Date.now() }, { merge: true });
    this.settings = { ...this.settings, ...fields };
  }
  // ---- activity log: login events, so the owner can monitor the system ----
  async logActivity(type, detail) {
    try {
      const ref = this.db.collection(COL.meta).doc('activity');
      const snap = await ref.get();
      const events = snap.exists && Array.isArray(snap.data().events) ? snap.data().events : [];
      events.push({
        type,
        detail: String(detail || '').slice(0, 80),
        at: Date.now(),
        ua: (navigator.userAgent || '').slice(0, 160),
      });
      await ref.set({ events: events.slice(-200) });
    } catch (e) { /* monitoring must never break the app */ }
  }
}

// ---------- Arabic helpers (shared with the assistant & the UI) ----------
export function normAr(s) {
  return (s || '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[ـًٌٍَُِّْ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
export function fmtMoney(n) {
  return Number(n || 0).toLocaleString('en-US') + ' جنيه';
}
export function todayISO() {
  return new Date().toISOString().slice(0, 10);
}
