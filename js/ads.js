// AlRahma — Facebook Ads: parse a job request written in Egyptian Arabic
// and generate a professional job-ad post.
// Pure functions (no Firebase): testable with `node --test test/test-ads.mjs`.
// The web UI only queues ads in Firestore (collection alrahma_ads); a
// separate publisher process posts them to Facebook. No token or key
// lives here or in any client code.
import { normAr } from './store.js';

// Local company-name matcher (same logic as the bot's helper, kept here so
// the Ads section does not depend on assistant.js).
function companyMatches(textNorm, name) {
  const n = normAr(name);
  if (!n) return false;
  if (textNorm.includes(n)) return true;
  const stripped = n.replace(/^شركه\s+/, '').trim();
  if (stripped && textNorm.includes(stripped)) return true;
  const first = stripped.split(' ').filter(Boolean)[0];
  if (first && first.length >= 3 && textNorm.includes(first)) return true;
  return false;
}

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const EASTERN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

// Arabic-Indic / Eastern Arabic digits -> Western digits.
export function normalizeDigits(s) {
  return String(s || '')
    .replace(/[٠-٩]/g, (ch) => String(ARABIC_DIGITS.indexOf(ch)))
    .replace(/[۰-۹]/g, (ch) => String(EASTERN_DIGITS.indexOf(ch)));
}

// Number words (normalized spelling: normAr turns أ->ا, ة->ه, ى->ي).
const WORD_NUM = {
  واحد: 1, واحده: 1, اتنين: 2, اثنين: 2, تلاته: 3, ثلاثه: 3, اربعه: 4,
  خمسه: 5, سته: 6, سبعه: 7, تمانيه: 8, ثمانيه: 8, تسعه: 9, عشره: 10,
  حداشر: 11, اتناشر: 12, تلتاشر: 13, اربعتاشر: 14, خمستاشر: 15,
  ستاشر: 16, سبعتاشر: 17, تمنتاشر: 18, تسعتاشر: 19, عشرين: 20,
  تلاتين: 30, اربعين: 40, خمسين: 50, ستين: 60, سبعين: 70,
  تمانين: 80, تسعين: 90, ميه: 100, مايه: 100,
};

// Job types, in the order they are checked. Keys are normalized words;
// a word matches when it equals the key or ends with it (so "للامن"
// and "والحراسه" match "امن" / "حراسه").
const ROLES = [
  { label: 'أمن', keys: ['امن', 'حراسه', 'سيكيورتي', 'حارس', 'بودي جارد'] },
  { label: 'نظافة', keys: ['نظافه', 'تنظيف', 'نظاف'] },
  { label: 'إنشاءات', keys: ['انشاءات', 'بناء', 'مقاولات', 'تشييد', 'معمار'] },
  { label: 'توصيل', keys: ['توصيل', 'مندوب', 'ديليفري', 'شحن'] },
  { label: 'سائق', keys: ['سايق', 'سواق', 'سائق', 'قياده'] },
  { label: 'طبخ', keys: ['طباخ', 'طبخ', 'شيف', 'مطعم'] },
  { label: 'كهرباء', keys: ['كهربايي', 'كهرباء', 'كهربائي'] },
  { label: 'سباكة', keys: ['سباك', 'سباكه'] },
  { label: 'نجارة', keys: ['نجار', 'نجاره'] },
  { label: 'حدادة', keys: ['حداد', 'حداده'] },
];

const COUNT_WORDS = ['فرد', 'افراد', 'عامل', 'عمال', 'شخص', 'اشخاص', 'موظف', 'موظفين'];
const REQUEST_WORDS = ['محتاجين', 'عايزين', 'عاوزين', 'مطلوب', 'عدد'];
const STOP_WORDS = ['المرتب', 'الراتب', 'من', 'في', 'العنوان', 'المكان', 'مطلوب', 'محتاجين', 'عايزين', 'عاوزين', 'عدد', 'العدد'];

const CITIES = {
  الاسكندريه: 'الإسكندرية', القاهره: 'القاهرة', الجيزه: 'الجيزة',
  المنصوره: 'المنصورة', طنطا: 'طنطا', اسيوط: 'أسيوط', المنيا: 'المنيا',
  سوهاج: 'سوهاج', قنا: 'قنا', الاقصر: 'الأقصر', اسوان: 'أسوان',
  بورسعيد: 'بورسعيد', السويس: 'السويس', الاسماعيليه: 'الإسماعيلية',
  الزقازيق: 'الزقازيق', دمنهور: 'دمنهور', 'بني سويف': 'بني سويف',
  الفيوم: 'الفيوم', المنوفيه: 'المنوفية', الشرقيه: 'الشرقية',
  الدقهليه: 'الدقهلية', البحيره: 'البحيرة', مطروح: 'مطروح',
  الرياض: 'الرياض', جده: 'جدة', مكه: 'مكة', الدمام: 'الدمام',
};

function findRole(norm) {
  const words = norm.split(' ').filter(Boolean);
  for (const role of ROLES) {
    for (const key of role.keys) {
      if (words.some((w) => w === key || w.endsWith(key))) return role.label;
    }
  }
  return null;
}

function extractCount(raw, norm) {
  // 1) digits next to a count word: "10 أفراد", "5 عمال"
  let m = raw.match(/(\d+)\s*(?:فرد|افراد|أفراد|عامل|عمال|شخص|اشخاص|أشخاص|موظف|موظفين)/);
  if (m) return Number(m[1]);
  // 2) digits right after a request word: "محتاجين 10"
  m = raw.match(/(?:محتاجين|عايزين|عاوزين|مطلوب|عدد)\s*(\d+)/);
  if (m) return Number(m[1]);
  // 3) a number word next to a request word or a count word: "عشرين فرد"
  const words = norm.split(' ').filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const n = WORD_NUM[words[i]];
    if (!n) continue;
    const prev = words[i - 1] || '';
    const next = words[i + 1] || '';
    if (REQUEST_WORDS.includes(prev) || COUNT_WORDS.includes(next)) return n;
  }
  return null;
}

function extractSalary(raw) {
  let m = raw.match(/(?:المرتب|الراتب|مرتب|راتب)\s*(?:هو|يكون)?\s*(\d[\d,]*)/);
  if (m) return Number(m[1].replace(/,/g, ''));
  m = raw.match(/(\d[\d,]*)\s*(?:جنيه|ج\.م|جنيه مصري)/);
  if (m) return Number(m[1].replace(/,/g, ''));
  return null;
}

function extractHours(raw) {
  // "من 8 الصبح لـ 8 بالليل" / "من الساعة 8 للساعة 4" / "من 9 لـ 5"
  // raw keeps "لـ" (lam + tatweel), so the separator allows an optional tatweel.
  let m = raw.match(/من\s+(?:الساع[ةه]\s+)?([^،,]+?)\s+(?:لـ?|إلى|الى)\s+(?:الساع[ةه]\s+)?([^،,]+)/);
  if (m) {
    const start = m[1].trim();
    let end = m[2].trim().replace(/\s+(العنوان|المكان|المرتب|الراتب|مكان العمل).*$/, '').trim();
    if (start && end && !/^(شرك|الشرك)/.test(start)) return `من ${start} إلى ${end}`;
  }
  // "وردية 12 ساعة" / "شفت 8 ساعات"
  m = raw.match(/(?:وردية|ورديه|شفت|شيفت)\s*(\d+)\s*ساع[ةه]/);
  if (m) return `وردية ${m[1]} ساعة`;
  m = raw.match(/(\d+)\s*ساع[ةه]\s*(?:في اليوم|يوميا|يوميًا|يوميا)?/);
  if (m) return `${m[1]} ساعة في اليوم`;
  return null;
}

function extractAddress(raw, norm) {
  // Explicit address first: "العنوان الإسكندرية"
  let m = raw.match(/(?:العنوان|مكان العمل|المكان)\s*[:：]?\s*([^،,]+)/);
  if (m) {
    let a = m[1].trim().replace(/\s+(المرتب|الراتب).*$/, '').trim();
    if (a) return a;
  }
  // Fallback: a known city mentioned anywhere.
  const words = norm.split(' ').filter(Boolean);
  for (const w of words) {
    if (CITIES[w]) return CITIES[w];
  }
  return null;
}

function findCompanyFallback(raw) {
  // "شركة X" when X is not in the companies list yet.
  const m = raw.match(/شرك[ةه]\s+([^\s،,]+(?:\s+[^\s،,]+){0,2})/);
  if (!m) return null;
  let name = m[1].trim();
  for (const stop of STOP_WORDS) {
    const idx = name.indexOf(' ' + stop);
    if (idx > 0) name = name.slice(0, idx).trim();
  }
  if (!name || STOP_WORDS.includes(name)) return null;
  // Generic references ("بالشركه بتاعتنا", "شركتنا") are not company names.
  const generic = ['بتاعتنا', 'بتاعنا', 'شركتنا', 'بتاعتكم', 'بتاعكم', 'الشركه', 'الشركة'];
  const firstWord = name.split(' ')[0];
  if (generic.includes(firstWord)) return null;
  return { name, id: null };
}

export function findCompanyInText(text, companies) {
  const norm = normAr(normalizeDigits(text));
  const sorted = (companies || []).slice().sort((a, b) => (b.name || '').length - (a.name || '').length);
  for (const c of sorted) {
    if (c.name && companyMatches(norm, c.name)) return { name: c.name, id: c.id };
  }
  return findCompanyFallback(normalizeDigits(text));
}

// Parse one chat message into ad fields. Missing fields are listed
// (Arabic labels) so the chat can ask for them instead of guessing.
export function parseAdRequest(text, companies) {
  const raw = normalizeDigits(text || '');
  const norm = normAr(raw);
  const company = findCompanyInText(text, companies);
  const role = findRole(norm);
  const count = extractCount(raw, norm);
  const salary = extractSalary(raw);
  const hours = extractHours(raw);
  const address = extractAddress(raw, norm);
  const missing = [];
  if (!company) missing.push('اسم الشركة');
  if (!role) missing.push('نوع الوظيفة (أمن / نظافة / إنشاءات / …)');
  if (!count) missing.push('عدد العمال');
  if (!salary) missing.push('المرتب');
  if (!hours) missing.push('مواعيد العمل');
  if (!address) missing.push('العنوان');
  return {
    company: company ? company.name : null,
    companyId: company ? company.id : null,
    role, count, salary, hours, address,
    missing,
  };
}

export function coreMissing(p) {
  return (p.missing || []).filter((m) => ['اسم الشركة', 'عدد العمال'].includes(m) || m.startsWith('نوع الوظيفة'));
}

// Build the Facebook post text from parsed fields. Missing details are
// simply left out of the post (never guessed).
export function generateAdText(p, whatsapp) {
  const countTxt = p.count ? (p.count === 1 ? 'فرد واحد' : `${p.count} أفراد`) : null;
  let headline;
  if (p.count && p.role) headline = `مطلوب ${countTxt} ${p.role}`;
  else if (p.count) headline = `مطلوب ${p.count === 1 ? 'فرد واحد' : p.count + ' عمال'}`;
  else if (p.role) headline = `مطلوب عمال ${p.role}`;
  else headline = 'مطلوب عمال';
  if (p.company) headline += ` — لشركة ${p.company}`;
  const lines = [
    '📢 إعلان توظيف — شركة الرحمة لتوريد العمالة',
    headline,
  ];
  if (p.role) lines.push(`🔹 الوظيفة: ${p.role}`);
  if (p.count) lines.push(`🔹 العدد المطلوب: ${countTxt}`);
  if (p.salary) lines.push(`💰 المرتب: ${Number(p.salary).toLocaleString('en-US')} جنيه`);
  if (p.hours) lines.push(`⏰ مواعيد العمل: ${p.hours}`);
  if (p.address) lines.push(`📍 العنوان: ${p.address}`);
  lines.push(whatsapp
    ? `📲 للتواصل والتقديم واتساب: ${whatsapp}`
    : '📲 للتواصل والتقديم واتساب: [رقم الواتساب]');
  return lines.join('\n');
}

// General company-intro post — used when the user asks for a post that is
// not a job ad (e.g. "عرف الناس بصفحتنا"), instead of interrogating him
// for job details he did not give.
export function generateIntroPost(whatsapp) {
  const lines = [
    '👋 أهلاً بيكم في صفحة شركة الرحمة لتوريد العمالة',
    '',
    'إحنا شركة متخصصة في توريد العمالة المدربة والمؤهلة لأصحاب الشركات والمصانع والمؤسسات.',
    'نوفر لكم:',
    '🔹 أفراد أمن وحراسة مدربين',
    '🔹 عمال نظافة محترفين',
    '🔹 عمال إنشاءات',
    '🔹 خدمات عمالة أخرى حسب احتياجك',
    '',
    'هدفنا نوصل العامل المناسب للمكان المناسب، بسرعة واحترافية والتزام كامل.',
    '📍 الإسكندرية، مصر',
  ];
  lines.push(whatsapp
    ? `📲 للتواصل والاستفسار واتساب: ${whatsapp}`
    : '📲 للتواصل والاستفسار واتساب: [رقم الواتساب]');
  return lines.join('\n');
}

// True when the user is asking for an intro/general post about the company
// ("عرف الناس بصفحتنا", "بوست تعريفي") — not a job ad.
export function isIntroRequest(text) {
  const n = normAr(normalizeDigits(text || ''));
  return ['تعريف', 'عرف الناس', 'عرفنا', 'بوست تعريفي', 'منشور تعريفي', 'قدم الشركه', 'عرف بالشركه', 'تعرف الناس', 'نعرف الناس'].some((k) => n.includes(normAr(k)));
}

// True when the parsed request has no job-like field at all, so the chat
// treats it as a general post request instead of asking for missing data.
export function isGeneralPost(p) {
  return !p.role && !p.count && !p.company && !p.salary && !p.hours && !p.address;
}
