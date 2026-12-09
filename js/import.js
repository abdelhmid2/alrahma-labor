// Partner-companies import: CSV + XLSX parsing.
// Every template column is honoured: status, fee per worker, requested
// count and payment status are imported as written — they must NOT be
// silently reset (an earlier version dropped them and stored every row
// as "not contacted" with fee 0, which would corrupt a 1000-row import).
// The companies collection has no email/address fields, so those two are
// folded into notes.
import { normAr } from './store.js';

export function parseCsvLine(line) {
  const out = [];
  let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function mapImportStatus(v) {
  const s = normAr(String(v || ''));
  if (/اتعاقد|متعاقد|contracted/i.test(s)) return 'contracted';
  if (/استجاب|رد|responded/i.test(s)) return 'responded';
  return 'not_contacted';
}

export function mapImportPayment(v) {
  const s = normAr(String(v || ''));
  if (/لسه|لم|ما قبض|not|unpaid/i.test(s)) return 'not_collected';
  if (/قبض|collected|paid/i.test(s)) return 'collected';
  return 'not_collected';
}

export function toNum(v) {
  const n = parseFloat(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export function toInt(v) {
  const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) ? n : 0;
}

// file: a File/Blob with .name. xlsxLib: the SheetJS global (window.XLSX)
// — required for .xlsx/.xls, not needed for .csv.
// Returns [{name, phone, contact_name, notes, status, fee_per_worker, requested_count, payment_status}]
export async function parseImportFile(file, xlsxLib) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const name = (file.name || '').toLowerCase();
  const rows = [];
  if (name.endsWith('.csv')) {
    const text = new TextDecoder('utf-8').decode(buf).replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return rows;
    const header = parseCsvLine(lines[0]);
    const idx = (re) => header.findIndex((h) => re.test(normAr(h)));
    const nameIdx = idx(/اسم|شرك|name|company/i);
    const phoneIdx = idx(/تليفون|هاتف|موبايل|phone/i);
    const contactIdx = idx(/مسؤول|تواصل|contact/i);
    const emailIdx = idx(/ايميل|بريد|email/i);
    const addressIdx = idx(/عنوان|address/i);
    const statusIdx = idx(/الحاله|الحالة|status/i);
    const feeIdx = idx(/الرسوم|fee|amount/i);
    const reqIdx = idx(/المطلوب|requested/i);
    const payIdx = idx(/التحصيل|القبض|payment|collected/i);
    const notesIdx = idx(/ملاحظات|notes/i);
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const at = (j) => (j >= 0 ? cols[j] || '' : '');
      const noteParts = [];
      if (at(emailIdx)) noteParts.push('البريد: ' + at(emailIdx));
      if (at(addressIdx)) noteParts.push('العنوان: ' + at(addressIdx));
      if (at(notesIdx)) noteParts.push(at(notesIdx));
      rows.push({
        name: at(nameIdx >= 0 ? nameIdx : 0),
        phone: at(phoneIdx),
        contact_name: at(contactIdx),
        notes: noteParts.join(' | '),
        status: mapImportStatus(at(statusIdx)),
        fee_per_worker: toNum(at(feeIdx)),
        requested_count: toInt(at(reqIdx)),
        payment_status: mapImportPayment(at(payIdx)),
      });
    }
  } else {
    if (!xlsxLib) throw new Error('ملف الإكسل محتاج مكتبة SheetJS — اتأكد إن النت شغال وحدّث الصفحة، أو استخدم ملف CSV');
    const wb = xlsxLib.read(buf, { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const json = xlsxLib.utils.sheet_to_json(ws, { defval: '' });
    for (const r of json) {
      const keys = Object.keys(r);
      const pick = (re) => { const k = keys.find((x) => re.test(normAr(x))); return k ? String(r[k]).trim() : ''; };
      const noteParts = [];
      if (pick(/ايميل|بريد|email/i)) noteParts.push('البريد: ' + pick(/ايميل|بريد|email/i));
      if (pick(/عنوان|address/i)) noteParts.push('العنوان: ' + pick(/عنوان|address/i));
      if (pick(/ملاحظات|notes/i)) noteParts.push(pick(/ملاحظات|notes/i));
      rows.push({
        name: pick(/اسم|شرك|name|company/i) || '',
        phone: pick(/تليفون|هاتف|موبايل|phone/i),
        contact_name: pick(/مسؤول|تواصل|contact/i),
        notes: noteParts.join(' | '),
        status: mapImportStatus(pick(/الحاله|الحالة|status/i)),
        fee_per_worker: toNum(pick(/الرسوم|fee|amount/i)),
        requested_count: toInt(pick(/المطلوب|requested/i)),
        payment_status: mapImportPayment(pick(/التحصيل|القبض|payment|collected/i)),
      });
    }
  }
  return rows;
}
