// AlRahma frontend: Arabic RTL SPA on GitHub Pages + Firebase Firestore.
// Same screens and flows as the tested Node version, but the data lives in
// the shared Firestore database (project wardiyat-allayl) so every team
// phone sees the same data live.
import { initFirebase, Store, hashPassword, verifyPassword, normAr, fmtMoney, todayISO } from './store.js';
import { handleAssistant, helpText } from './assistant.js';
import { parseAdRequest, generateAdText, generateIntroPost, isGeneralPost, isIntroRequest, normalizeDigits } from './ads.js';
import { parseImportFile } from './import.js';
import { compressImage, sha256HexOfFile, dataUrlTooBig } from './photos.js';
import { IMG, hero, companyLogoHTML } from './images.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = fmtMoney;
const today = todayISO;

let store = null;
let authed = false;
let currentTab = 'dashboard';
let chatHistory = [];
let assistantCtx = { lastSuggestedId: null, suggestedIds: [] };
let adsChat = [];
let adsDraft = null;
let adsPendingText = '';
let adsFilter = 'all';
let adsRulesMissing = false;

let secFilter = { q: '', status: '', company: '' };
let partnerFilter = { q: '', status: '' };
let expFilter = { company: '', month: '' };

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  setTimeout(() => t.classList.add('hidden'), 3200);
}

function hideSplash() {
  const s = document.getElementById('boot-splash');
  if (s) s.style.display = 'none';
}

function showDbNotReady() {
  hideSplash();
  authed = false;
  $('#app-view').classList.add('hidden');
  $('#login-view').classList.remove('hidden');
  $('#setup-box').classList.add('hidden');
  $('#login-box').classList.add('hidden');
  $('#db-not-ready').classList.remove('hidden');
  $('#login-error').classList.add('hidden');
}

function showLogin(setupNeeded) {
  hideSplash();
  authed = false;
  $('#app-view').classList.add('hidden');
  $('#login-view').classList.remove('hidden');
  $('#db-not-ready').classList.add('hidden');
  $('#setup-box').classList.toggle('hidden', !setupNeeded);
  $('#login-box').classList.toggle('hidden', !!setupNeeded);
  $('#login-error').classList.add('hidden');
}

function showApp() {
  hideSplash();
  authed = true;
  $('#login-view').classList.add('hidden');
  $('#app-view').classList.remove('hidden');
  switchTab('dashboard');
}

function isDbNotReadyError(e) {
  const msg = String((e && (e.code || e.message)) || '');
  return /permission-denied|insufficient permissions/i.test(msg);
}

async function boot() {
  try {
    const { db } = await initFirebase();
    store = new Store(db);
    store.onFirestoreError = (e) => { if (isDbNotReadyError(e)) showDbNotReady(); };
    let authDoc;
    try {
      authDoc = await store.getAuthDoc();
    } catch (e) {
      if (isDbNotReadyError(e)) { showDbNotReady(); return; }
      throw e;
    }
    store.subscribeAll();
    store.onChange(() => {
      if (!authed) return;
      if ($('#modal-root').innerHTML) return; // don't clobber an open form
      const ae = document.activeElement;
      if (ae && (ae.id === 'sec-q' || ae.id === 'pt-q')) return; // don't steal focus while typing
      if (currentTab === 'dashboard') renderDashboard();
      else if (currentTab === 'sections') renderSections();
      else if (currentTab === 'partners') renderPartners();
      else if (currentTab === 'expenses') renderExpenses();
      // Ads tab: only refresh the history list, never the chat/draft —
      // a full re-render would wipe what the user is typing.
      else if (currentTab === 'ads') renderAdsHistory();
    });
    if (!authDoc) showLogin(true);
    else if (sessionStorage.getItem('alrahma_auth') === '1') showApp();
    else showLogin(false);
  } catch (e) {
    console.error(e);
    if (isDbNotReadyError(e)) showDbNotReady();
    else if (typeof firebase === 'undefined' || !store) {
      // Libraries or database unreachable (weak/blocked connection):
      // keep the splash up with a clear message instead of a dead form.
      const msg = document.getElementById('boot-msg');
      if (msg) msg.textContent = 'مش قادرين نوصل لقاعدة البيانات. اتأكد من النت وحدّث الصفحة.';
      const slow = document.getElementById('boot-slow');
      if (slow) slow.style.display = 'block';
      const retry = document.getElementById('boot-retry');
      if (retry) retry.style.display = 'block';
    } else showLogin(false);
  }
}

// ---------- auth ----------
$('#setup-btn').addEventListener('click', async () => {
  const u = $('#setup-user').value.trim();
  const p = $('#setup-pass').value;
  const p2 = $('#setup-pass2').value;
  const err = $('#login-error');
  const showErr = (m) => { err.textContent = m; err.classList.remove('hidden'); };
  if (u.length < 3) return showErr('اسم المستخدم لازم 3 حروف على الأقل');
  if (p.length < 4) return showErr('كلمة السر لازم 4 حروف على الأقل');
  if (p !== p2) return showErr('كلمتا السر مش متطابقين');
  try {
    const existing = await store.getAuthDoc();
    if (existing) return showErr('الحساب اتعمل قبل كده — سجل دخول');
    const { salt, hash } = await hashPassword(p);
    await store.createAuth(u, salt, hash);
    sessionStorage.setItem('alrahma_auth', '1');
    toast('اتعمل الحساب الموحد — احفظ اليوزر والباسورد');
    showApp();
  } catch (e) { showErr(isDbNotReadyError(e) ? 'قاعدة البيانات لسه مش جاهزة — انشر قواعد Firestore الأول' : e.message); }
});

async function doLogin() {
  const err = $('#login-error');
  try {
    const a = await store.getAuthDoc();
    if (!a) return showLogin(true);
    const ok = $('#login-user').value.trim() === a.username
      && (await verifyPassword($('#login-pass').value, a.salt, a.hash));
    if (!ok) {
      store.logActivity('login_failed', $('#login-user').value.trim());
      err.textContent = 'اليوزر أو الباسورد غلط'; err.classList.remove('hidden'); return;
    }
    store.logActivity('login', $('#login-user').value.trim());
    sessionStorage.setItem('alrahma_auth', '1');
    showApp();
  } catch (e) {
    err.textContent = isDbNotReadyError(e) ? 'قاعدة البيانات لسه مش جاهزة — انشر قواعد Firestore الأول' : e.message;
    err.classList.remove('hidden');
  }
}
$('#login-btn').addEventListener('click', doLogin);
$('#login-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
$('#retry-db-btn').addEventListener('click', () => location.reload());

$('#logout-btn').addEventListener('click', () => {
  sessionStorage.removeItem('alrahma_auth');
  showLogin(false);
});

$('#change-pass-btn').addEventListener('click', () => {
  openModal(`
    <h3>🔒 تغيير كلمة السر الموحدة</h3>
    <label>كلمة السر الحالية<input id="cp-cur" type="password"></label>
    <label>كلمة السر الجديدة<input id="cp-new" type="password"></label>
    <label>تأكيد الجديدة<input id="cp-new2" type="password"></label>
    <div id="cp-err" class="error hidden"></div>
    <div class="actions">
      <button class="btn primary" id="cp-save">حفظ</button>
      <button class="btn" onclick="closeModal()">إلغاء</button>
    </div>
    <p class="hint">بعد التغيير، الفريق كله هيدخل بالباسورد الجديدة.</p>
  `);
  $('#cp-save').addEventListener('click', async () => {
    const cur = $('#cp-cur').value, nw = $('#cp-new').value, nw2 = $('#cp-new2').value;
    const err = $('#cp-err');
    if (nw.length < 4) { err.textContent = 'الجديدة لازم 4 حروف على الأقل'; err.classList.remove('hidden'); return; }
    if (nw !== nw2) { err.textContent = 'كلمتا السر مش متطابقين'; err.classList.remove('hidden'); return; }
    try {
      const a = await store.getAuthDoc();
      if (!(await verifyPassword(cur, a.salt, a.hash))) { err.textContent = 'كلمة السر الحالية غلط'; err.classList.remove('hidden'); return; }
      const { salt, hash } = await hashPassword(nw);
      await store.updateAuth({ salt, hash });
      sessionStorage.removeItem('alrahma_auth');
      closeModal();
      toast('اتغيرت كلمة السر — سجل دخول بيها تاني');
      showLogin(false);
    } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
  });
});

// ---------- tabs ----------
function switchTab(tab) {
  currentTab = tab;
  $$('#tabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab-panel').forEach((p) => p.classList.add('hidden'));
  $('#tab-' + tab).classList.remove('hidden');
  if (tab === 'dashboard') renderDashboard();
  if (tab === 'sections') renderSections();
  if (tab === 'partners') renderPartners();
  if (tab === 'expenses') renderExpenses();
  if (tab === 'assistant') renderAssistant();
  if (tab === 'ads') renderAds();
}
$$('#tabs .tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

// ---------- modal ----------
function openModal(html) {
  $('#modal-root').innerHTML = `<div class="modal-backdrop" onclick="if(event.target===this)closeModal()"><div class="modal">${html}</div></div>`;
}
function closeModal() { $('#modal-root').innerHTML = ''; }
window.closeModal = closeModal;

// ---------- shared data helpers ----------
function companiesCache() { return store.listCompanies(); }
function workersCache() { return store.listWorkers(); }
function companyName(id) {
  const c = store.getCompany(id);
  return c ? c.name : '';
}
function companyStats(c) {
  const ws = workersCache().filter((w) => String(w.company_id) === String(c.id));
  const supplied = ws.length;
  const active = ws.filter((w) => w.status === 'active').length;
  const left = supplied - active;
  const income = (c.fee_per_worker || 0) * supplied;
  const expenses = store.listExpenses()
    .filter((e) => String(e.company_id) === String(c.id))
    .reduce((s, e) => s + (e.amount || 0), 0);
  return { workers: ws, supplied, active, left, income, expenses, net: income - expenses };
}
async function findOrCreateCompany(name, extra = {}) {
  const clean = (name || '').trim();
  if (!clean) throw new Error('اسم الشركة مطلوب');
  const found = companiesCache().find((c) => normAr(c.name) === normAr(clean));
  if (found) return found;
  const id = await store.addCompany({
    name: clean,
    phone: extra.phone || '',
    contact_name: extra.contact_name || '',
    notes: extra.notes || '',
    logo_data: '',
    status: 'not_contacted',
    fee_per_worker: extra.fee_per_worker || 0,
    requested_count: extra.requested_count || 0,
    payment_status: 'not_collected',
    collected_at: null,
    contracted_at: null,
  });
  return store.getCompany(id) || { id, name: clean };
}

// ---------- dashboard ----------
function renderDashboard() {
  const el = $('#tab-dashboard');
  const companies = companiesCache();
  const workers = workersCache();
  const active = workers.filter((w) => w.status === 'active').length;
  const left = workers.length - active;
  let incomeDue = 0, collected = 0;
  for (const co of companies) {
    const n = workers.filter((w) => String(w.company_id) === String(co.id)).length;
    const inc = (co.fee_per_worker || 0) * n;
    incomeDue += inc;
    if (co.payment_status === 'collected') collected += inc;
  }
  const month = today().slice(0, 7);
  const exMonth = store.listExpenses().filter((e) => (e.date || '').slice(0, 7) === month).reduce((s, e) => s + (e.amount || 0), 0);
  const exTotal = store.listExpenses().reduce((s, e) => s + (e.amount || 0), 0);
  const months = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push(d.toISOString().slice(0, 7));
  }
  const byMonth = months.map((m) => {
    let income = 0;
    for (const w of workers) {
      if ((w.start_date || '').slice(0, 7) === m) {
        const co = companies.find((x) => String(x.id) === String(w.company_id));
        income += co?.fee_per_worker || 0;
      }
    }
    const ex = store.listExpenses().filter((e) => (e.date || '').slice(0, 7) === m).reduce((s, e) => s + (e.amount || 0), 0);
    return { month: m, income, expenses: ex, net: income - ex };
  });
  const recent = workers.slice(0, 8);
  el.innerHTML = `
    ${hero(IMG.dashboard, '📊 الرئيسية والجرد', 'كل أرقام الشركة في مكان واحد — الشركات والعمال والدخل والمصروفات')}
    <div class="section-title"><h2>نظرة سريعة</h2><span class="badge green">اليوم: ${today()}</span></div>
    <div class="stats">
      <div class="stat"><div class="num">${companies.length}</div><div class="lbl">شركة (اتعاقدنا ${companies.filter((x) => x.status === 'contracted').length} • استجابت ${companies.filter((x) => x.status === 'responded').length} • لسه ${companies.filter((x) => x.status === 'not_contacted').length})</div></div>
      <div class="stat"><div class="num">${workers.length}</div><div class="lbl">عامل (${active} شغال • ${left} مشي)</div></div>
      <div class="stat gold"><div class="num">${fmt(incomeDue)}</div><div class="lbl">الدخل المستحق (قبضنا ${fmt(collected)} • لسه ${fmt(incomeDue - collected)})</div></div>
      <div class="stat red"><div class="num">${fmt(exMonth)}</div><div class="lbl">مصروفات الشهر ده (الإجمالي ${fmt(exTotal)})</div></div>
    </div>
    <div class="stats">
      <div class="stat"><div class="num">${fmt(incomeDue - exTotal)}</div><div class="lbl">الصافي الكلي (دخل − مصروفات)</div></div>
    </div>
    ${hero(IMG.inventory, 'الجرد الشهري — الدخل والمصروفات والصافي', 'دخل كل شهر ناقص مصروفاته = الصافي', true)}
    <div class="table-wrap"><table>
      <tr><th>الشهر</th><th>الدخل</th><th>المصروفات</th><th>الصافي</th></tr>
      ${byMonth.map((m) => `<tr><td>${m.month}</td><td class="num">${fmt(m.income)}</td><td class="num">${fmt(m.expenses)}</td><td class="num"><b>${fmt(m.net)}</b></td></tr>`).join('')}
      <tr><td><b>الإجمالي</b></td><td class="num"><b>${fmt(incomeDue)}</b></td><td class="num"><b>${fmt(exTotal)}</b></td><td class="num"><b>${fmt(incomeDue - exTotal)}</b></td></tr>
    </table></div>
    <div class="section-title"><h2>آخر العمال المسجلين</h2><button class="btn sm" onclick="switchTab('sections')">كل العمال ←</button></div>
    <div id="dash-recent">${recent.length ? recent.map((w) => workerRow(w)).join('') : '<p class="empty">لسه مفيش عمال — ضيف أول عامل من تبويب الأقسام والعمال.</p>'}</div>
  `;
}

function workerRow(w) {
  const img = w.photo_data ? `<img class="avatar" src="${esc(w.photo_data)}" alt="">` : `<span class="avatar">${esc((w.name || '?')[0])}</span>`;
  const st = w.status === 'left'
    ? `<span class="badge red">مشي${w.left_date ? ' ' + esc(w.left_date) : ''}</span>`
    : `<span class="badge green">شغال</span>`;
  return `<div class="worker-row">
    ${img}
    <div class="worker-info">
      <div class="worker-name">${esc(w.name)} ${st}</div>
      <div class="worker-sub">${esc(companyName(w.company_id))} • ${esc(w.phone || '')} • ${esc(w.job || '')} • بداية: ${esc(w.start_date || '')}</div>
    </div>
    <div class="worker-actions">
      <button class="btn sm" onclick="openWorkerDetail('${esc(w.id)}')">الملف</button>
      ${w.status === 'active'
        ? `<button class="btn sm" onclick="markLeft('${esc(w.id)}', '${esc(w.name)}')">سجل إنه مشي</button>`
        : `<button class="btn sm" onclick="restoreWorker('${esc(w.id)}')">رجعه شغال</button>`}
    </div>
  </div>`;
}

// ---------- sections & workers ----------
function renderSections() {
  const el = $('#tab-sections');
  const companies = companiesCache();
  const list = companies.filter((c) => workersCache().some((w) => String(w.company_id) === String(c.id)));
  el.innerHTML = `
    ${hero(IMG.workers, '🏢 الأقسام والعمال', 'كل قسم بشركته وعماله — ضيف عامل والقسم بتاع شركته بيتعمل أوتوماتيك')}
    <div class="section-title"><h2>العمال</h2>
      <span><button class="btn primary sm" onclick="openWorkerForm()">➕ إضافة عامل</button>
      <button class="btn sm" onclick="openCompanyForm()">➕ إضافة شركة</button></span>
    </div>
    <div class="toolbar">
      <input id="sec-q" type="search" placeholder="ابحث بالاسم أو التليفون…" value="${esc(secFilter.q)}">
      <select id="sec-status">
        <option value="">كل الحالات</option>
        <option value="active" ${secFilter.status === 'active' ? 'selected' : ''}>شغال</option>
        <option value="left" ${secFilter.status === 'left' ? 'selected' : ''}>مشي</option>
      </select>
      <select id="sec-company"><option value="">كل الشركات</option>
        ${companies.map((c) => `<option value="${esc(c.id)}" ${String(secFilter.company) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
      </select>
    </div>
    <div id="sec-list"></div>
    <div class="section-title"><h2>أقسام الشركات</h2></div>
    <div class="grid">
      ${list.length ? list.map((c) => {
        const st = companyStats(c);
        return `
        <div class="company-card" onclick="openCompanyDetail('${esc(c.id)}')">
          <div class="company-head">
            ${companyLogoHTML(c)}
            <div><div class="company-name">${esc(c.name)}</div>
            <div class="company-meta">${st.supplied} عامل • ${st.active} شغال • ${st.left} مشي</div></div>
          </div>
          <div class="money-row"><span>المستحق</span><b>${fmt(st.income)}</b></div>
          <div class="money-row"><span>المصروفات</span><b>${fmt(st.expenses)}</b></div>
          <div class="money-row"><span>الصافي</span><b>${fmt(st.net)}</b></div>
          <div style="margin-top:6px"><span class="badge ${c.payment_status === 'collected' ? 'green' : 'amber'}">${c.payment_status === 'collected' ? '✅ قبضنا' : '⏳ لسه ما قبضناش'}</span></div>
        </div>`;
      }).join('') : '<p class="empty">لسه مفيش أقسام — ضيف أول عامل وهتتعمل قسم شركته أوتوماتيك.</p>'}
    </div>
  `;
  $('#sec-q').addEventListener('input', (e) => { secFilter.q = e.target.value; renderWorkerList(); });
  $('#sec-status').addEventListener('change', (e) => { secFilter.status = e.target.value; renderWorkerList(); });
  $('#sec-company').addEventListener('change', (e) => { secFilter.company = e.target.value; renderWorkerList(); });
  renderWorkerList();
}

function renderWorkerList() {
  const box = $('#sec-list');
  if (!box) return;
  const q = (secFilter.q || '').trim();
  const nq = normAr(q);
  const dq = q.replace(/\D/g, '');
  let list = workersCache();
  if (secFilter.company) list = list.filter((w) => String(w.company_id) === String(secFilter.company));
  if (secFilter.status) list = list.filter((w) => w.status === secFilter.status);
  if (q) {
    list = list.filter((w) =>
      (nq && normAr(w.name).includes(nq)) ||
      (dq && (w.phone || '').replace(/\D/g, '').includes(dq)) ||
      (dq && (w.national_id || '').includes(dq)));
  }
  box.innerHTML = list.length
    ? list.map((w) => workerRow(w)).join('')
    : '<p class="empty">مفيش عمال مطابقين للبحث.</p>';
}

function fileInputPreview(inputId, previewId) {
  const inp = document.getElementById(inputId);
  const prev = document.getElementById(previewId);
  if (!inp || !prev) return;
  inp.addEventListener('change', () => {
    prev.innerHTML = '';
    for (const f of inp.files) {
      const img = document.createElement('img');
      img.src = URL.createObjectURL(f);
      prev.appendChild(img);
    }
  });
}

function openWorkerForm(existing, presetCompany) {
  const w = existing || {};
  openModal(`
    <h3>${w.id ? '✏️ تعديل عامل' : '➕ إضافة عامل جديد'}</h3>
    <div class="two-col">
      <label>الاسم *<input id="wf-name" value="${esc(w.name || '')}"></label>
      <label>رقم التليفون<input id="wf-phone" value="${esc(w.phone || '')}" dir="ltr" style="text-align:right"></label>
      <label>الرقم القومي<input id="wf-nid" value="${esc(w.national_id || '')}" dir="ltr" style="text-align:right"></label>
      <label>المهنة / الوظيفة<input id="wf-job" value="${esc(w.job || '')}"></label>
      <label>الشركة اللي رايح فيها *<input id="wf-company" list="company-list" value="${esc(w.company_name || presetCompany || '')}" placeholder="اكتب اسم الشركة — لو جديدة هتتعمل قسم أوتوماتيك"></label>
      <datalist id="company-list">${companiesCache().map((c) => `<option value="${esc(c.name)}">`).join('')}</datalist>
      <label>تاريخ بداية الشغل<input id="wf-date" type="date" value="${esc(w.start_date || today())}"></label>
      <label>ملاحظات<input id="wf-notes" value="${esc(w.notes || '')}"></label>
    </div>
    <label>الصورة الشخصية<input id="wf-photo" type="file" accept="image/*"><span class="file-preview" id="wf-photo-prev"></span></label>
    <label>صورة البطاقة<input id="wf-idphoto" type="file" accept="image/*"><span class="file-preview" id="wf-idphoto-prev"></span></label>
    <div id="wf-err" class="error hidden"></div>
    <div class="actions">
      <button class="btn primary" id="wf-save">حفظ</button>
      <button class="btn" onclick="closeModal()">إلغاء</button>
    </div>
  `);
  fileInputPreview('wf-photo', 'wf-photo-prev');
  fileInputPreview('wf-idphoto', 'wf-idphoto-prev');
  $('#wf-save').addEventListener('click', async () => {
    const errEl = $('#wf-err');
    const showErr = (m) => { errEl.textContent = m; errEl.classList.remove('hidden'); };
    const name = $('#wf-name').value.trim();
    const companyNameVal = $('#wf-company').value.trim();
    if (!name) return showErr('اسم العامل مطلوب');
    if (!companyNameVal) return showErr('اسم الشركة مطلوب');
    try {
      const co = await findOrCreateCompany(companyNameVal);
      const fields = {
        name,
        phone: $('#wf-phone').value.trim(),
        national_id: $('#wf-nid').value.trim(),
        job: $('#wf-job').value.trim(),
        company_id: co.id,
        start_date: $('#wf-date').value || today(),
        notes: $('#wf-notes').value.trim(),
      };
      const ph = $('#wf-photo').files[0];
      if (ph) {
        const c = await compressImage(ph, 900, 0.72);
        if (!c) return showErr('الصورة الشخصية مش مقروءة');
        if (dataUrlTooBig(c.dataUrl)) return showErr('الصورة الشخصية كبيرة أوي — اختار صورة أصغر');
        fields.photo_data = c.dataUrl;
      }
      const idp = $('#wf-idphoto').files[0];
      if (idp) {
        const c = await compressImage(idp, 900, 0.72);
        if (!c) return showErr('صورة البطاقة مش مقروءة');
        if (dataUrlTooBig(c.dataUrl)) return showErr('صورة البطاقة كبيرة أوي — اختار صورة أصغر');
        fields.id_photo_data = c.dataUrl;
        fields.id_photo_hash = await sha256HexOfFile(idp);
      }
      if (w.id) {
        await store.updateWorker(w.id, fields);
        toast('اتعدل العامل');
      } else {
        fields.status = 'active';
        fields.left_date = null;
        fields.id_photo_hash = fields.id_photo_hash || '';
        fields.photo_data = fields.photo_data || '';
        fields.id_photo_data = fields.id_photo_data || '';
        // If this worker already exists (same phone or same name), update his
        // record (attach the new photo) instead of creating a duplicate.
        const digits = (s) => String(s || '').replace(/[^0-9]/g, '');
        const dup = workersCache().find((x) =>
          (fields.phone && digits(x.phone) && digits(x.phone) === digits(fields.phone)) ||
          (fields.name && String(x.name).trim() === String(fields.name).trim()));
        if (dup) {
          await store.updateWorker(dup.id, fields);
          toast('اتعدلت بيانات العامل (موجود قبل كده، ومكررتوش)');
        } else {
          await store.addWorker(fields);
          toast('اتسجل العامل في قسم شركته');
        }
      }
      closeModal();
      renderSections();
    } catch (e) { showErr(e.message); }
  });
}
window.openWorkerForm = openWorkerForm;
window.openWorkerFormById = (id) => {
  const w = store.getWorker(id);
  if (!w) return;
  openWorkerForm({ ...w, company_name: companyName(w.company_id) });
};

function openCompanyForm() {
  openModal(`
    <h3>➕ إضافة شركة</h3>
    <label>اسم الشركة *<input id="cf-name"></label>
    <div class="two-col">
      <label>التليفون<input id="cf-phone" dir="ltr" style="text-align:right"></label>
      <label>اسم المسؤول<input id="cf-contact"></label>
      <label>المبلغ على العامل (جنيه)<input id="cf-fee" type="number" min="0" value="0"></label>
      <label>عدد العمال المطلوب<input id="cf-req" type="number" min="0" value="0"></label>
    </div>
    <label>الحالة
      <select id="cf-status">
        <option value="not_contacted">لسه ما توصلناش</option>
        <option value="responded">استجابت</option>
        <option value="contracted" selected>اتعاقدنا</option>
      </select>
    </label>
    <label>ملاحظات<input id="cf-notes"></label>
    <div id="cf-err" class="error hidden"></div>
    <div class="actions">
      <button class="btn primary" id="cf-save">حفظ</button>
      <button class="btn" onclick="closeModal()">إلغاء</button>
    </div>
  `);
  $('#cf-save').addEventListener('click', async () => {
    try {
      const name = $('#cf-name').value.trim();
      if (!name) throw new Error('اسم الشركة مطلوب');
      await findOrCreateCompany(name, {
        phone: $('#cf-phone').value.trim(),
        contact_name: $('#cf-contact').value.trim(),
        fee_per_worker: Number($('#cf-fee').value) || 0,
        requested_count: Number($('#cf-req').value) || 0,
        notes: $('#cf-notes').value.trim(),
      });
      const status = $('#cf-status').value;
      if (status !== 'not_contacted') {
        const co = companiesCache().find((c) => normAr(c.name) === normAr(name));
        if (co) await store.updateCompany(co.id, { status, contracted_at: status === 'contracted' ? today() : null });
      }
      closeModal(); toast('اتضافت الشركة'); renderSections();
    } catch (e) { const er = $('#cf-err'); er.textContent = e.message; er.classList.remove('hidden'); }
  });
}
window.openCompanyForm = openCompanyForm;

function openWorkerDetail(id) {
  const w = store.getWorker(id);
  if (!w) { toast('العامل مش موجود'); return; }
  const cn = companyName(w.company_id);
  openModal(`
    <h3>📄 ملف العامل: ${esc(w.name)}</h3>
    <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:10px">
      ${w.photo_data ? `<img class="detail-img" src="${esc(w.photo_data)}">` : ''}
      ${w.id_photo_data ? `<div><div class="hint">صورة البطاقة</div><img class="detail-img" src="${esc(w.id_photo_data)}"></div>` : ''}
    </div>
    <div class="kv"><span>التليفون</span><b class="num">${esc(w.phone || '—')}</b></div>
    <div class="kv"><span>الرقم القومي</span><b class="num">${esc(w.national_id || '—')}</b></div>
    <div class="kv"><span>المهنة</span><b>${esc(w.job || '—')}</b></div>
    <div class="kv"><span>الشركة</span><b>${esc(cn || '—')}</b></div>
    <div class="kv"><span>تاريخ بداية الشغل</span><b>${esc(w.start_date || '—')}</b></div>
    <div class="kv"><span>الحالة</span><b>${w.status === 'left' ? 'مشي' + (w.left_date ? ' ' + esc(w.left_date) : '') : 'شغال'}</b></div>
    ${w.notes ? `<div class="kv"><span>ملاحظات</span><b>${esc(w.notes)}</b></div>` : ''}
    <div class="actions">
      <button class="btn primary" onclick="closeModal(); openWorkerFormById('${esc(w.id)}')">تعديل</button>
      ${w.status === 'active'
        ? `<button class="btn" onclick="markLeft('${esc(w.id)}', '${esc(w.name)}')">سجل إنه مشي</button>`
        : `<button class="btn" onclick="restoreWorker('${esc(w.id)}')">رجعه شغال</button>`}
      <button class="btn danger" onclick="deleteWorker('${esc(w.id)}', '${esc(w.name)}')">حذف نهائي</button>
      <button class="btn" onclick="closeModal()">إغلاق</button>
    </div>
  `);
}
window.openWorkerDetail = openWorkerDetail;

async function markLeft(id, name) {
  if (!confirm(`تسجل إن ${name} مشي؟ بياناته هتفضل محفوظة.`)) return;
  try {
    await store.updateWorker(id, { status: 'left', left_date: today() });
    closeModal(); toast('اتسجل إنه مشي — بياناته محفوظة');
    if (currentTab === 'sections') renderSections(); else if (currentTab === 'dashboard') renderDashboard();
  } catch (e) { toast(e.message); }
}
window.markLeft = markLeft;

async function restoreWorker(id) {
  try {
    await store.updateWorker(id, { status: 'active', left_date: null });
    closeModal(); toast('رجع شغال');
    if (currentTab === 'sections') renderSections(); else renderDashboard();
  } catch (e) { toast(e.message); }
}
window.restoreWorker = restoreWorker;

async function deleteWorker(id, name) {
  if (!confirm(`تحذف ${name} نهائي من السيستم؟`)) return;
  try {
    await store.deleteWorker(id);
    closeModal(); toast('اتحذف العامل');
    if (currentTab === 'sections') renderSections(); else renderDashboard();
  } catch (e) { toast(e.message); }
}
window.deleteWorker = deleteWorker;

function openCompanyDetail(id) {
  const co = store.getCompany(id);
  if (!co) { toast('الشركة مش موجودة'); return; }
  const st = companyStats(co);
  openModal(`
    <h3>🏢 ${esc(co.name)}</h3>
    <div class="company-head">
      ${companyLogoHTML(co)}
      <div>
        <div>${esc(co.phone || '')} ${co.contact_name ? '• ' + esc(co.contact_name) : ''}</div>
        <div class="company-meta">الحالة: ${co.status === 'contracted' ? 'اتعاقدنا' : co.status === 'responded' ? 'استجابت' : 'لسه ما توصلناش'}</div>
      </div>
    </div>
    <div class="kv"><span>المطلوب</span><b>${co.requested_count || 0} عامل</b></div>
    <div class="kv"><span>وردنا لها</span><b>${st.supplied} عامل (${st.active} شغال • ${st.left} مشي)</b></div>
    <div class="kv"><span>المبلغ على العامل</span><b>${fmt(co.fee_per_worker)}</b></div>
    <div class="kv"><span>المستحق</span><b>${fmt(st.income)}</b></div>
    <div class="kv"><span>المصروفات عليها</span><b>${fmt(st.expenses)}</b></div>
    <div class="kv"><span>الصافي</span><b>${fmt(st.net)}</b></div>
    <div class="kv"><span>القبض</span><b>${co.payment_status === 'collected' ? '✅ قبضنا' + (co.collected_at ? ' ' + esc(co.collected_at) : '') : '⏳ لسه ما قبضناش'}</b></div>
    <h3 style="margin-top:14px">عمال الشركة (${st.workers.length})</h3>
    ${st.workers.length ? st.workers.map((w) => workerRow(w)).join('') : '<p class="empty">مفيش عمال لسه.</p>'}
    <div class="actions">
      <button class="btn primary" onclick="closeModal(); openWorkerForm(null, '${esc(co.name)}')">➕ إضافة عامل للشركة دي</button>
      <button class="btn" onclick="togglePayment('${esc(co.id)}', '${co.payment_status}')">${co.payment_status === 'collected' ? 'سجل: لسه ما قبضناش' : 'سجل: قبضنا'}</button>
      <button class="btn" onclick="closeModal()">إغلاق</button>
    </div>
  `);
}
window.openCompanyDetail = openCompanyDetail;

async function togglePayment(id, current) {
  try {
    const next = current === 'collected' ? 'not_collected' : 'collected';
    await store.updateCompany(id, {
      payment_status: next,
      collected_at: next === 'collected' ? today() : null,
    });
    closeModal(); toast(next === 'collected' ? 'اتسجل: قبضنا ✅' : 'اتسجل: لسه ما قبضناش');
    if (currentTab === 'sections') renderSections(); else renderDashboard();
  } catch (e) { toast(e.message); }
}
window.togglePayment = togglePayment;

// ---------- partners ----------
function renderPartners() {
  const el = $('#tab-partners');
  const companies = companiesCache();
  let list = companies;
  if (partnerFilter.status) list = list.filter((c) => c.status === partnerFilter.status);
  if (partnerFilter.q) {
    const nq = normAr(partnerFilter.q);
    list = list.filter((c) => normAr(c.name).includes(nq) || (c.phone || '').includes(partnerFilter.q));
  }
  const counts = {
    all: companies.length,
    not_contacted: companies.filter((c) => c.status === 'not_contacted').length,
    responded: companies.filter((c) => c.status === 'responded').length,
    contracted: companies.filter((c) => c.status === 'contracted').length,
  };
  el.innerHTML = `
    ${hero(IMG.partners, '🤝 الشركات اللي بنتعاون معاها', 'كل الشركات اللي بنكلمها — لسه ما توصلناش، استجابت، اتعاقدنا')}
    <div class="section-title"><h2>النسبة والحالة</h2>
      <span><button class="btn primary sm" onclick="openCompanyForm()">➕ إضافة شركة</button></span>
    </div>
    <div class="stats">
      <div class="stat"><div class="num">${counts.all}</div><div class="lbl">إجمالي الشركات</div></div>
      <div class="stat"><div class="num">${counts.contracted}</div><div class="lbl">اتعاقدنا معاهم</div></div>
      <div class="stat"><div class="num">${counts.responded}</div><div class="lbl">استجابت</div></div>
      <div class="stat"><div class="num">${counts.not_contacted}</div><div class="lbl">لسه ما توصلناش</div></div>
    </div>
    <div class="toolbar">
      <input id="pt-q" type="search" placeholder="ابحث باسم الشركة…" value="${esc(partnerFilter.q)}">
      <select id="pt-status">
        <option value="">كل الحالات</option>
        <option value="not_contacted" ${partnerFilter.status === 'not_contacted' ? 'selected' : ''}>لسه ما توصلناش</option>
        <option value="responded" ${partnerFilter.status === 'responded' ? 'selected' : ''}>استجابت</option>
        <option value="contracted" ${partnerFilter.status === 'contracted' ? 'selected' : ''}>اتعاقدنا</option>
      </select>
      <label class="btn sm" style="cursor:pointer">📥 استيراد إكسل / CSV<input id="pt-import" type="file" accept=".xlsx,.xls,.csv" style="display:none"></label>
    </div>
    <p class="hint">استيراد ملف إكسل فيه أسماء الشركات — الحالة والرسوم لكل عامل وعدد المطلوب وحالة التحصيل بيتستوردوا زي ما هم في الملف. الشركات الموجودة أصلاً مش هتتكرر.</p>
    <div class="table-wrap"><table>
      <tr><th>الشركة</th><th>الحالة</th><th>المطلوب</th><th>وردنا</th><th>المستحق</th><th>القبض</th><th></th></tr>
      ${list.length ? list.map((c) => {
        const st = companyStats(c);
        return `
        <tr>
          <td><b>${esc(c.name)}</b><br><span class="company-meta">${esc(c.phone || '')} ${esc(c.contact_name || '')}</span></td>
          <td><span class="badge ${c.status === 'contracted' ? 'green' : c.status === 'responded' ? 'amber' : 'gray'}">${c.status === 'contracted' ? 'اتعاقدنا' : c.status === 'responded' ? 'استجابت' : 'لسه ما توصلناش'}</span></td>
          <td class="num">${c.requested_count || 0}</td>
          <td class="num">${st.supplied}</td>
          <td class="num">${fmt(st.income)}</td>
          <td>${c.payment_status === 'collected' ? '✅ قبضنا' : '⏳ لسه'}</td>
          <td><button class="btn sm" onclick="openPartnerEdit('${esc(c.id)}')">تعديل</button></td>
        </tr>`;
      }).join('') : '<tr><td colspan="7" class="empty">مفيش شركات مطابقة.</td></tr>'}
    </table></div>
  `;
  $('#pt-q').addEventListener('input', (e) => { partnerFilter.q = e.target.value; renderPartners(); });
  $('#pt-status').addEventListener('change', (e) => { partnerFilter.status = e.target.value; renderPartners(); });
  $('#pt-import').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      if (!window.XLSX) {
        toast('جاري تجهيز الاستيراد...');
        await new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
          s.onload = resolve;
          s.onerror = () => reject(new Error('xlsx load failed'));
          document.head.appendChild(s);
        });
      }
      const rows = await parseImportFile(f, window.XLSX);
      const known = new Set(companiesCache().map((x) => normAr(x.name)));
      let imported = 0, skipped = 0;
      // Firestore batches hold max 500 writes — commit in chunks.
      let cur = store.db.batch();
      let curN = 0;
      const commitCur = async () => { if (curN) { await cur.commit(); curN = 0; } };
      for (const r of rows) {
        const nm = (r.name || '').trim();
        if (!nm || known.has(normAr(nm))) { skipped++; continue; }
        const ref = store.db.collection('alrahma_companies').doc();
        cur.set(ref, {
          name: nm,
          phone: r.phone || '',
          contact_name: r.contact_name || '',
          notes: r.notes || '',
          logo_data: '',
          status: r.status || 'not_contacted',
          fee_per_worker: r.fee_per_worker || 0,
          requested_count: r.requested_count || 0,
          payment_status: r.payment_status || 'not_collected',
          contracted_at: r.status === 'contracted' ? today() : null,
          collected_at: r.payment_status === 'collected' ? today() : null,
          created_at: Date.now(),
        });
        known.add(normAr(nm));
        imported++;
        curN++;
        if (curN >= 400) { await commitCur(); cur = store.db.batch(); }
      }
      await commitCur();
      toast(`اتستورد ${imported} شركة جديدة (اتخطى ${skipped} مكرر)`);
      renderPartners();
    } catch (err) { toast(err.message); }
    e.target.value = '';
  });
}

function openPartnerEdit(id) {
  const c = store.getCompany(id);
  if (!c) return;
  openModal(`
    <h3>✏️ تعديل شركة: ${esc(c.name)}</h3>
    <div class="two-col">
      <label>التليفون<input id="pe-phone" value="${esc(c.phone || '')}" dir="ltr" style="text-align:right"></label>
      <label>اسم المسؤول<input id="pe-contact" value="${esc(c.contact_name || '')}"></label>
      <label>المبلغ على العامل (جنيه)<input id="pe-fee" type="number" min="0" value="${c.fee_per_worker || 0}"></label>
      <label>عدد العمال المطلوب<input id="pe-req" type="number" min="0" value="${c.requested_count || 0}"></label>
    </div>
    <label>الحالة
      <select id="pe-status">
        <option value="not_contacted" ${c.status === 'not_contacted' ? 'selected' : ''}>لسه ما توصلناش</option>
        <option value="responded" ${c.status === 'responded' ? 'selected' : ''}>استجابت</option>
        <option value="contracted" ${c.status === 'contracted' ? 'selected' : ''}>اتعاقدنا</option>
      </select>
    </label>
    <label>حالة القبض
      <select id="pe-pay">
        <option value="not_collected" ${c.payment_status === 'not_collected' ? 'selected' : ''}>لسه ما قبضناش</option>
        <option value="collected" ${c.payment_status === 'collected' ? 'selected' : ''}>قبضنا</option>
      </select>
    </label>
    <label>ملاحظات<input id="pe-notes" value="${esc(c.notes || '')}"></label>
    <label>لوجو الشركة<input id="pe-logo" type="file" accept="image/*"><span class="file-preview" id="pe-logo-prev"></span></label>
    <div id="pe-err" class="error hidden"></div>
    <div class="actions">
      <button class="btn primary" id="pe-save">حفظ</button>
      <button class="btn" onclick="closeModal()">إلغاء</button>
    </div>
  `);
  fileInputPreview('pe-logo', 'pe-logo-prev');
  $('#pe-save').addEventListener('click', async () => {
    try {
      const fields = {
        phone: $('#pe-phone').value.trim(),
        contact_name: $('#pe-contact').value.trim(),
        fee_per_worker: Number($('#pe-fee').value) || 0,
        requested_count: Number($('#pe-req').value) || 0,
        status: $('#pe-status').value,
        payment_status: $('#pe-pay').value,
        notes: $('#pe-notes').value.trim(),
      };
      if (fields.status === 'contracted' && !c.contracted_at) fields.contracted_at = today();
      if (fields.payment_status === 'collected' && !c.collected_at) fields.collected_at = today();
      if (fields.payment_status === 'not_collected') fields.collected_at = null;
      const logoFile = $('#pe-logo').files[0];
      if (logoFile) {
        const lg = await compressImage(logoFile, 400, 0.72);
        if (!lg) throw new Error('صورة اللوجو مش مقروءة');
        if (dataUrlTooBig(lg.dataUrl)) throw new Error('صورة اللوجو كبيرة أوي — اختار صورة أصغر');
        fields.logo_data = lg.dataUrl;
      }
      await store.updateCompany(id, fields);
      closeModal(); toast('اتعدلت الشركة'); renderPartners();
    } catch (e) { const er = $('#pe-err'); er.textContent = e.message; er.classList.remove('hidden'); }
  });
}
window.openPartnerEdit = openPartnerEdit;

// ---------- expenses ----------
const CAT_AR = { sponsored_ads: 'إعلانات ممولة', page_subscription: 'اشتراكات صفحة', ai_subscription: 'اشتراكات AI', other: 'أخرى' };

function renderExpenses() {
  const el = $('#tab-expenses');
  const companies = companiesCache();
  let list = store.listExpenses();
  if (expFilter.company) list = list.filter((e) => String(e.company_id) === String(expFilter.company));
  if (expFilter.month) list = list.filter((e) => (e.date || '').slice(0, 7) === expFilter.month);
  const total = list.reduce((s, e) => s + (e.amount || 0), 0);
  const months = [...new Set(store.listExpenses().map((e) => (e.date || '').slice(0, 7)))].sort().reverse();
  el.innerHTML = `
    ${hero(IMG.expenses, '💸 المصروفات', 'إعلانات ممولة واشتراكات وغيرها — على شركة معينة أو عامة، والصافي بيتحسب منها')}
    <div class="section-title"><h2>كل المصروفات</h2>
      <button class="btn primary sm" onclick="openExpenseForm()">➕ إضافة مصروف</button>
    </div>
    <div class="stats">
      <div class="stat red"><div class="num">${fmt(total)}</div><div class="lbl">إجمالي المصروفات المعروضة</div></div>
    </div>
    <div class="toolbar">
      <select id="ex-company"><option value="">كل الشركات + العامة</option>
        ${companies.map((c) => `<option value="${esc(c.id)}" ${String(expFilter.company) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
      </select>
      <select id="ex-month"><option value="">كل الشهور</option>
        ${months.map((m) => `<option value="${m}" ${expFilter.month === m ? 'selected' : ''}>${m}</option>`).join('')}
      </select>
    </div>
    <div class="table-wrap"><table>
      <tr><th>التاريخ</th><th>النوع</th><th>الشركة</th><th>المبلغ</th><th>ملاحظة</th><th></th></tr>
      ${list.length ? list.map((e) => `
        <tr>
          <td>${esc(e.date || '')}</td>
          <td>${esc(CAT_AR[e.category] || e.category)}</td>
          <td>${esc(e.company_id ? companyName(e.company_id) : 'عام')}</td>
          <td class="num">${fmt(e.amount)}</td>
          <td>${esc(e.note || '')}</td>
          <td><button class="btn sm danger" onclick="deleteExpense('${esc(e.id)}')">حذف</button></td>
        </tr>`).join('') : '<tr><td colspan="6" class="empty">مفيش مصروفات.</td></tr>'}
    </table></div>
    <p class="hint">الصافي = الدخل من الشركات − كل المصروفات. شوف الجرد الكامل في تبويب «الرئيسية والجرد».</p>
  `;
  $('#ex-company').addEventListener('change', (e) => { expFilter.company = e.target.value; renderExpenses(); });
  $('#ex-month').addEventListener('change', (e) => { expFilter.month = e.target.value; renderExpenses(); });
}

function openExpenseForm() {
  openModal(`
    <h3>➕ إضافة مصروف</h3>
    <div class="two-col">
      <label>النوع
        <select id="ef-cat">
          <option value="sponsored_ads">إعلانات ممولة</option>
          <option value="page_subscription">اشتراكات صفحة</option>
          <option value="ai_subscription">اشتراكات AI</option>
          <option value="other">أخرى</option>
        </select>
      </label>
      <label>المبلغ (جنيه)<input id="ef-amount" type="number" min="1" step="0.01"></label>
      <label>التاريخ<input id="ef-date" type="date" value="${today()}"></label>
      <label>الشركة (اختياري — لو المصروف على شركة معينة)
        <select id="ef-company"><option value="">عام (مش على شركة)</option>
          ${companiesCache().map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}
        </select>
      </label>
    </div>
    <label>ملاحظة<input id="ef-note" placeholder="مثال: إعلان ممول لشركة النور"></label>
    <div id="ef-err" class="error hidden"></div>
    <div class="actions">
      <button class="btn primary" id="ef-save">حفظ</button>
      <button class="btn" onclick="closeModal()">إلغاء</button>
    </div>
  `);
  $('#ef-save').addEventListener('click', async () => {
    try {
      const amount = Number($('#ef-amount').value);
      if (!amount || amount <= 0) throw new Error('اكتب مبلغ صحيح');
      const cats = ['sponsored_ads', 'page_subscription', 'ai_subscription', 'other'];
      const category = cats.includes($('#ef-cat').value) ? $('#ef-cat').value : 'other';
      await store.addExpense({
        category,
        amount,
        date: ($('#ef-date').value || today()).slice(0, 10),
        company_id: $('#ef-company').value ? $('#ef-company').value : null,
        note: $('#ef-note').value.trim(),
      });
      closeModal(); toast('اتسجل المصروف'); renderExpenses();
    } catch (e) { const er = $('#ef-err'); er.textContent = e.message; er.classList.remove('hidden'); }
  });
}
window.openExpenseForm = openExpenseForm;

async function deleteExpense(id) {
  if (!confirm('تحذف المصروف ده؟')) return;
  try {
    await store.deleteExpense(id);
    toast('اتحذف المصروف'); renderExpenses();
  } catch (e) { toast(e.message); }
}
window.deleteExpense = deleteExpense;

// ---------- voice input: speak instead of typing (Arabic) ----------
// Uses the browser's speech recognition (Chrome on Android works well).
// The recognized text lands in the input so the user can fix it before
// sending. If the browser has no speech recognition, the mic hides itself.
function wireVoice(btn, input) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!btn || !input) return;
  if (!SR) { btn.style.display = 'none'; return; }
  let rec = null;
  btn.addEventListener('click', () => {
    if (rec) { try { rec.stop(); } catch (e) { /* already stopped */ } return; }
    rec = new SR();
    rec.lang = 'ar-EG';
    rec.interimResults = true;
    rec.continuous = false;
    const base = input.value ? input.value.trim() + ' ' : '';
    btn.textContent = '🔴 بسمعك…';
    rec.onresult = (e) => {
      let t = '';
      for (const r of e.results) t += r[0].transcript;
      input.value = base + t;
    };
    rec.onerror = () => { toast('المايك مش شغال هنا — اتأكد إنك سامح للمتصفح بالمايك، أو اكتب بإيدك'); };
    rec.onend = () => { rec = null; btn.textContent = '🎤'; input.focus(); };
    try { rec.start(); } catch (e) { rec = null; btn.textContent = '🎤'; }
  });
}

// ---------- assistant ----------
function renderAssistant() {
  const el = $('#tab-assistant');
  el.innerHTML = `
    <div class="bot-profile">
      <img src="${IMG.bot}" alt="مساعد شركة الرحمة" onerror="this.style.display='none'">
      <div>
        <div class="bot-name">🤖 مساعد شركة الرحمة</div>
        <div class="bot-sub">اسأله عن أي عامل أو شركة بالاسم أو التليفون أو صورة البطاقة، أو اطلب منه رقم شركة تكلمها.</div>
      </div>
    </div>
    <div class="section-title"><h2>💬 اسأل المساعد</h2><span class="hint">اكتب سؤالك بإيدك زي ما تحب، أو اضغط 🎤 واتكلم — مش لازم صيغة معينة</span></div>
    <div class="quick">
      <button class="btn sm" onclick="askAssistant('كام شركة ما اتعاقدناش معها لسه؟')">كام شركة ما اتعاقدناش معها لسه؟</button>
      <button class="btn sm" onclick="askAssistant('ابعتلي رقم شركة أكلمها')">ابعتلي رقم شركة أكلمها</button>
      <button class="btn sm" onclick="askAssistant('متعاقدين مع كام شركة؟')">متعاقدين مع كام شركة؟</button>
      <button class="btn sm" onclick="askAssistant('عندي كام قسم؟')">عندي كام قسم؟</button>
      <button class="btn sm" onclick="askAssistant('الجرد')">الجرد</button>
      <button class="btn sm" onclick="askAssistant('المصروفات')">المصروفات</button>
    </div>
    <div class="chat" id="chat-box">
      ${chatHistory.length ? chatHistory.map((m) => `<div class="msg ${m.who}">${m.img ? `<img class="detail-img" src="${esc(m.img)}">` : ''}${esc(m.text)}</div>`).join('') : '<div class="msg bot">اسألني عن أي عامل أو شركة — بالاسم أو رقم التليفون أو صورة البطاقة. أو قولي «ابعتلي رقم شركة أكلمها» وأنا أديك رقم من الشركات اللي لسه ما اتعاقدناش معاها.</div>'}
    </div>
    <div class="chat-input">
      <input id="chat-text" placeholder="اكتب سؤالك… مثال: عمال شركة النور" autocomplete="off">
      <button class="btn" id="chat-mic" title="اتكلم بدل ما تكتب">🎤</button>
      <label class="btn" title="ابعت صورة بطاقة">📷<input id="chat-photo" type="file" accept="image/*" style="display:none"></label>
      <button class="btn primary" id="chat-send">ابعت</button>
    </div>
  `;
  const box = $('#chat-box');
  box.scrollTop = box.scrollHeight;
  $('#chat-send').addEventListener('click', sendChat);
  wireVoice($('#chat-mic'), $('#chat-text'));
  $('#chat-text').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
  $('#chat-photo').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    pushMsg('user', '📷 [صورة بطاقة]');
    try {
      const hash = await sha256HexOfFile(f);
      const res = await handleAssistant(store, { text: '', photoHash: hash, ctx: assistantCtx });
      assistantCtx = res.ctx || assistantCtx;
      pushMsg('bot', res.reply);
      if (res.worker && res.worker.id_photo_data) pushMsg('bot', '📷 صورة البطاقة:', res.worker.id_photo_data);
    } catch (err) { pushMsg('bot', 'حصلت مشكلة: ' + err.message); }
    e.target.value = '';
  });
}

function pushMsg(who, text, img) {
  chatHistory.push({ who, text, img: img || null });
  const box = $('#chat-box');
  if (box) {
    const div = document.createElement('div');
    div.className = 'msg ' + who;
    if (img) {
      const im = document.createElement('img');
      im.className = 'detail-img';
      im.src = img;
      div.appendChild(im);
    }
    div.appendChild(document.createTextNode(text));
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }
}

async function sendChat() {
  const inp = $('#chat-text');
  const text = inp.value.trim();
  if (!text) return;
  inp.value = '';
  pushMsg('user', text);
  try {
    const res = await handleAssistant(store, { text, ctx: assistantCtx });
    assistantCtx = res.ctx || assistantCtx;
    pushMsg('bot', res.reply);
    if (res.worker && res.worker.id_photo_data) pushMsg('bot', '📷 صورة البطاقة:', res.worker.id_photo_data);
  } catch (e) { pushMsg('bot', 'حصلت مشكلة: ' + e.message); }
}
window.askAssistant = (q) => { const inp = $('#chat-text'); if (inp) { inp.value = q; sendChat(); } };

// ---------- facebook ads ----------
function adsPushMsg(who, text) {
  adsChat.push({ who, text });
  const box = $('#ads-chat-box');
  if (box) {
    const div = document.createElement('div');
    div.className = 'msg ' + who;
    div.textContent = text;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }
}

function draftSummary(d) {
  const parts = [];
  if (d.company) parts.push(`• الشركة: ${d.company}`);
  if (d.role) parts.push(`• الوظيفة: ${d.role}`);
  if (d.count) parts.push(`• العدد: ${d.count} ${d.count === 1 ? 'فرد' : 'أفراد'}`);
  if (d.salary) parts.push(`• المرتب: ${fmt(d.salary)}`);
  if (d.hours) parts.push(`• مواعيد العمل: ${d.hours}`);
  if (d.address) parts.push(`• العنوان: ${d.address}`);
  return parts.join('\n');
}

function mergeDraft(base, p) {
  const d = base || { company: null, companyId: null, role: null, count: null, salary: null, hours: null, address: null };
  for (const k of ['company', 'companyId', 'role', 'count', 'salary', 'hours', 'address']) {
    if (p[k] !== null && p[k] !== undefined) d[k] = p[k];
  }
  d.missing = [];
  if (!d.company) d.missing.push('اسم الشركة');
  if (!d.role) d.missing.push('نوع الوظيفة (أمن / نظافة / إنشاءات / …)');
  if (!d.count) d.missing.push('عدد العمال');
  if (!d.salary) d.missing.push('المرتب');
  if (!d.hours) d.missing.push('مواعيد العمل');
  if (!d.address) d.missing.push('العنوان');
  return d;
}

async function adsSend() {
  const inp = $('#ads-text');
  const text = inp.value.trim();
  if (!text) return;
  inp.value = '';
  adsPushMsg('user', text);
  const norm = normAr(normalizeDigits(text));
  const wantsPublish = /^(انشر|تمام|خلاص|اوك|نشر)/.test(norm);
  // The user is the boss: whatever he says gets done, no questions asked.
  // Missing details are simply left out of the post, never a reason to stop.
  if (wantsPublish && adsDraft) {
    adsPendingText = generateAdText(adsDraft, store.getAdsSettings().adsWhatsapp || '');
    showAdsDraft(adsPendingText);
    adsPushMsg('bot', 'دي مسودة الإعلان 👇 راجعها وعدّلها لو عايز، وبعدين دوس «انشر الإعلان».');
    return;
  }
  const parsed = parseAdRequest(text, companiesCache());
  const isNewRequest = /(محتاجين|عايزين|عاوزين|مطلوب)/.test(norm);
  adsDraft = mergeDraft(isNewRequest ? null : adsDraft, parsed);
  const wa = store.getAdsSettings().adsWhatsapp || '';
  // Intro/general post request ("عرف الناس بصفحتنا") — make the intro post
  // directly, never a broken job ad.
  if (isIntroRequest(text) || isGeneralPost(adsDraft)) {
    adsDraft = { company: null, companyId: null, role: null, count: 0, salary: 0, hours: '', address: '', missing: [], general: true, imageUrl: 'images/hero-ads.jpg' };
    adsPendingText = generateIntroPost(wa);
  } else {
    adsPendingText = generateAdText(adsDraft, wa);
  }
  showAdsDraft(adsPendingText);
  adsPushMsg('bot', 'دي مسودة البوست 👇 راجعها وعدّلها لو عايز، وبعدين دوس «انشر الإعلان».');
}
window.askAds = (q) => { const inp = $('#ads-text'); if (inp) { inp.value = q; adsSend(); } };

function showAdsDraft(text) {
  const slot = $('#ads-draft-slot');
  if (!slot) return;
  adsPendingText = text;
  const imgHtml = adsDraft && adsDraft.imageUrl
    ? `<img src="${esc(adsDraft.imageUrl)}" alt="صورة الإعلان" style="width:100%;border-radius:12px;margin-bottom:10px" onerror="this.style.display='none'">`
    : '';
  slot.innerHTML = `
    <div class="ads-draft">
      <div class="ads-draft-title">📝 مسودة الإعلان — راجعها وعدّلها قبل النشر</div>
      ${imgHtml}
      <textarea id="ads-draft-text" rows="9">${esc(text)}</textarea>
      <div class="actions">
        <button class="btn primary" id="ads-publish">✅ انشر الإعلان</button>
        <button class="btn" id="ads-edit">✏️ تعديل النص</button>
        <button class="btn" id="ads-discard">إلغاء المسودة</button>
      </div>
      <p class="hint">النشر بيسجّل الإعلان في قايمة الانتظار (بانتظار النشر) — فرعون بينشره على صفحة الفيسبوك لما تقوله.</p>
    </div>`;
  $('#ads-publish').addEventListener('click', publishAdsDraft);
  $('#ads-edit').addEventListener('click', () => { const ta = $('#ads-draft-text'); ta.focus(); toast('عدّل النص في المربع، وبعدين دوس «انشر الإعلان»'); });
  $('#ads-discard').addEventListener('click', () => {
    adsDraft = null; adsPendingText = '';
    $('#ads-draft-slot').innerHTML = '';
    adsPushMsg('bot', 'اتلغت المسودة. ابعت طلب جديد في أي وقت.');
  });
}

async function publishAdsDraft() {
  if (!adsDraft) return;
  const text = ($('#ads-draft-text')?.value || adsPendingText || '').trim();
  if (!text) { toast('نص الإعلان فاضي'); return; }
  const btn = $('#ads-publish');
  if (btn) btn.disabled = true;
  try {
    await store.addAd({
      text,
      company: adsDraft.company || '',
      companyId: adsDraft.companyId || null,
      role: adsDraft.role || '',
      count: adsDraft.count || 0,
      salary: adsDraft.salary || 0,
      hours: adsDraft.hours || '',
      address: adsDraft.address || '',
      imageUrl: adsDraft.imageUrl || '',
      general: !!adsDraft.general,
      status: 'pending',
    });
    adsDraft = null; adsPendingText = '';
    const slot = $('#ads-draft-slot');
    if (slot) slot.innerHTML = '';
    adsPushMsg('bot', '✅ اتسجل الإعلان في قايمة الانتظار — حالته «بانتظار النشر». قولي لفرعون ينشره على الصفحة.');
    toast('اتسجل الإعلان — بانتظار النشر');
    await store.loadAds();
    renderAdsHistory();
  } catch (e) {
    if (isDbNotReadyError(e)) {
      adsRulesMissing = true;
      adsPushMsg('bot', 'مقدرتش أسجّل الإعلان — قواعد الإعلانات لسه متنشرتش في Firebase. انشر البلوك الجديد من ملف firestore-rules-alrahma.txt وبعدها جرّب تاني.');
    } else {
      adsPushMsg('bot', 'حصلت مشكلة وأنا بسجّل الإعلان: ' + e.message);
    }
    if (btn) btn.disabled = false;
  }
}

function renderAdsSettings() {
  const box = $('#ads-settings');
  if (!box) return;
  const s = store.getAdsSettings();
  const groups = store.listAdGroups();
  box.innerHTML = `
    <div class="ads-settings">
      <label>رقم الواتساب اللي يتحط في الإعلانات
        <input id="ads-wa" dir="ltr" style="text-align:right" placeholder="مثال: 01000000000" value="${esc(s.adsWhatsapp || '')}">
      </label>
      <button class="btn primary sm" id="ads-wa-save">حفظ رقم الواتساب</button>
      ${s.adsWhatsapp ? `<span class="hint">الرقم الحالي: <b class="num">${esc(s.adsWhatsapp)}</b> — هيتحط في أي إعلان جديد.</span>` : '<span class="hint">لسه متسجلش رقم — الإعلانات هتطلع بـ [رقم الواتساب] لحد ما تسجله.</span>'}
      <div class="section-title"><h2>🎯 جروبات الفيسبوك المستهدفة</h2></div>
      <p class="hint">النشر بيروح للصفحة + الجروبات دي، كام جروب قليل كل يوم عشان الصفحة متتقيدش. ضيف أسماء الجروبات اللي بتنشر شغل (مثال: جروبات وظايف أمن في الإسكندرية).</p>
      <div class="chat-input">
        <input id="ads-group-name" placeholder="اسم الجروب…">
        <button class="btn primary" id="ads-group-add">➕ إضافة جروب</button>
      </div>
      <div id="ads-groups-list">${groups.length ? groups.map((g) => `
        <div class="worker-row" style="margin-bottom:6px">
          <div class="worker-info"><div class="worker-name">👥 ${esc(g.name)}</div></div>
          <button class="btn sm danger" onclick="deleteAdsGroup('${esc(g.id)}')">حذف</button>
        </div>`).join('') : '<p class="empty">لسه مفيش جروبات — ضيف أول جروب.</p>'}
      </div>
    </div>`;
  $('#ads-wa-save').addEventListener('click', async () => {
    const v = $('#ads-wa').value.trim().replace(/[\s-]/g, '');
    if (!/^\+?\d{9,15}$/.test(v)) { toast('اكتب رقم واتساب صحيح (9 أرقام على الأقل)'); return; }
    try {
      await store.saveAdsSettings({ adsWhatsapp: v });
      toast('اتحفظ رقم الواتساب ✅');
      renderAdsSettings();
    } catch (e) {
      toast(isDbNotReadyError(e) ? 'قواعد الإعلانات لسه متنشرتش — انشر البلوك الجديد من firestore-rules-alrahma.txt' : e.message);
    }
  });
  $('#ads-group-add').addEventListener('click', async () => {
    const name = $('#ads-group-name').value.trim();
    if (!name) return;
    try {
      await store.addAdGroup(name);
      await store.loadAdGroups();
      renderAdsSettings();
      toast('اتضاف الجروب');
    } catch (e) {
      toast(isDbNotReadyError(e) ? 'قواعد الإعلانات لسه متنشرتش — انشر البلوك الجديد من firestore-rules-alrahma.txt' : e.message);
    }
  });
  $('#ads-group-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#ads-group-add').click(); });
}
window.deleteAdsGroup = async (id) => {
  try {
    await store.deleteAdGroup(id);
    await store.loadAdGroups();
    renderAdsSettings();
    toast('اتحذف الجروب');
  } catch (e) { toast(e.message); }
};

function renderAdsHistory() {
  const box = $('#ads-history');
  if (!box) return;
  let list = store.listAds();
  if (adsFilter !== 'all') list = list.filter((a) => a.status === adsFilter);
  const STATUS = { pending: ['amber', '⏳ بانتظار النشر'], published: ['green', '✅ اتنشر'], failed: ['red', '❌ فشل النشر'] };
  box.innerHTML = list.length ? list.map((a) => {
    const [cls, label] = STATUS[a.status] || STATUS.pending;
    const d = a.created_at ? new Date(a.created_at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : '';
    const preview = (a.text || '').length > 140 ? (a.text || '').slice(0, 140) + '…' : (a.text || '');
    return `<div class="ad-card">
      <div class="ad-card-head">
        <b>${esc(a.company || '—')}</b>
        <span class="badge ${cls}">${label}</span>
      </div>
      <div class="ad-card-meta">${esc(a.role || '')}${a.count ? ' • ' + a.count + ' ' + (a.count === 1 ? 'فرد' : 'أفراد') : ''}${a.salary ? ' • المرتب ' + fmt(a.salary) : ''} • ${d}</div>
      <div class="ad-card-text">${esc(preview)}</div>
      <div class="actions">
        <button class="btn sm" onclick="copyAdText('${esc(a.id)}')">📋 نسخ الإعلان</button>
      </div>
    </div>`;
  }).join('') : '<p class="empty">لسه مفيش إعلانات — ابعت أول طلب من الشات فوق.</p>';
}
window.copyAdText = async (id) => {
  const a = store.listAds().find((x) => String(x.id) === String(id));
  if (!a) return;
  try {
    await navigator.clipboard.writeText(a.text || '');
    toast('اتنسخ الإعلان — الصقه في الجروب أو الصفحة');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = a.text || '';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('اتنسخ الإعلان'); }
    catch { toast('النسخ مش شغال في المتصفح ده — حدد النص وانسخه يدوي'); }
    ta.remove();
  }
};

async function loadAdsData() {
  try {
    await store.loadAdsSettings();
    await store.loadAdGroups();
    await store.loadAds();
    const wasMissing = adsRulesMissing;
    adsRulesMissing = false;
    if (wasMissing && currentTab === 'ads') renderAds();
  } catch (e) {
    if (isDbNotReadyError(e)) {
      if (!adsRulesMissing && currentTab === 'ads') { adsRulesMissing = true; renderAds(); }
      adsRulesMissing = true;
    } else {
      console.error(e);
    }
  }
  if (currentTab === 'ads') { renderAdsSettings(); renderAdsHistory(); }
}

function renderAds() {
  const el = $('#tab-ads');
  // keep an edited draft text across re-renders
  const ta = $('#ads-draft-text');
  if (ta) adsPendingText = ta.value;
  el.innerHTML = `
    ${hero(IMG.ads, '📣 الإعلانات', 'شات الإعلانات — قوله محتاجين كام عامل وفين، وهو يجهز الإعلان، وفرعون ينشره على صفحة الفيسبوك')}
    <div class="ads-note">📌 الإعلان اللي تنشره من هنا بيتسجل في قايمة الانتظار، وفرعون بينشره على صفحة الفيسبوك «شركة الرحمة لتوريد العمالة» لما تقوله. الجروبات بتنشر يدوي (نسخ الإعلان) — عشان الصفحة متتقيدش. اللي ييجي على الواتساب انت اللي بترد عليه بإيدك.</div>
    ${adsRulesMissing ? `<div class="error">قواعد الإعلانات لسه متنشرتش في Firebase — انشر البلوك الجديد من ملف <span class="num">firestore-rules-alrahma.txt</span> (قسم «الإعلانات») وبعدها حدّث الصفحة.</div>` : ''}
    <div class="section-title"><h2>💬 شات الإعلانات</h2><span class="hint">اكتب طلبك بالعربي زي ما بتتكلم، أو اضغط 🎤 واتكلم على طول</span></div>
    <div class="quick">
      <button class="btn sm" onclick="askAds('محتاجين 10 أفراد أمن لشركة النسور، المرتب 5000 جنيه، من 8 الصبح لـ 8 بالليل، العنوان الإسكندرية')">مثال: 10 أفراد أمن</button>
      <button class="btn sm" onclick="askAds('عايزين 5 عمال نظافة لشركة النور المرتب 4000')">مثال: 5 عمال نظافة</button>
    </div>
    <div class="chat" id="ads-chat-box">
      ${adsChat.length ? adsChat.map((m) => `<div class="msg ${m.who}">${esc(m.text)}</div>`).join('') : '<div class="msg bot">اكتبلي محتاجين إيه — مثال: «محتاجين 10 أفراد أمن لشركة النسور، المرتب 5000 جنيه، من 8 الصبح لـ 8 بالليل، العنوان الإسكندرية» — وأنا أجهزلك الإعلان.</div>'}
    </div>
    <div id="ads-draft-slot"></div>
    <div class="chat-input">
      <input id="ads-text" placeholder="اكتب طلب الإعلان…" autocomplete="off">
      <button class="btn" id="ads-mic" title="اتكلم بدل ما تكتب">🎤</button>
      <button class="btn primary" id="ads-send">ابعت</button>
    </div>
    <div class="section-title"><h2>⚙️ إعدادات الإعلانات</h2></div>
    <div id="ads-settings"></div>
    <div class="section-title"><h2>📋 الإعلانات</h2>
      <select id="ads-filter" style="width:auto">
        <option value="all" ${adsFilter === 'all' ? 'selected' : ''}>كل الإعلانات</option>
        <option value="pending" ${adsFilter === 'pending' ? 'selected' : ''}>بانتظار النشر</option>
        <option value="published" ${adsFilter === 'published' ? 'selected' : ''}>اتنشر</option>
      </select>
    </div>
    <div id="ads-history"></div>
  `;
  const box = $('#ads-chat-box');
  box.scrollTop = box.scrollHeight;
  $('#ads-send').addEventListener('click', adsSend);
  wireVoice($('#ads-mic'), $('#ads-text'));
  $('#ads-text').addEventListener('keydown', (e) => { if (e.key === 'Enter') adsSend(); });
  $('#ads-filter').addEventListener('change', (e) => { adsFilter = e.target.value; renderAdsHistory(); });
  if (adsDraft) showAdsDraft(adsPendingText);
  renderAdsSettings();
  renderAdsHistory();
  loadAdsData();
}

// ---------- expose for inline handlers ----------
window.switchTab = switchTab;

boot();
