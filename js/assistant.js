// Assistant chat brain (Arabic): answers questions typed by hand in the
// system chat, looks workers up by name / phone / ID-photo hash, lists a
// company's workers, reports money, expenses and inventory, and runs the
// partner-company calling flow (count not-yet-contracted companies, hand
// out a phone number to call, record contracted / not-contracted).
// Store-agnostic: works with the Firestore store in the browser.
import { normAr, fmtMoney, todayISO } from './store.js';

const CATEGORY_AR = {
  sponsored_ads: 'إعلانات ممولة',
  page_subscription: 'اشتراكات صفحة',
  ai_subscription: 'اشتراكات AI',
  other: 'أخرى',
};
const STATUS_AR = { not_contacted: 'لسه ما توصلناش', responded: 'استجابت', contracted: 'اتعاقدنا' };
const PAY_AR = { collected: 'قبضنا', not_collected: 'لسه ما قبضناش' };

function workerLine(w) {
  const st = w.status === 'left' ? `مشي (${w.left_date || ''})` : 'شغال';
  return `• ${w.name} — ${w.phone || 'بدون تليفون'} — ${w.job || 'بدون مهنة'} — بداية: ${w.start_date} — ${st}`;
}

function workerFull(w, companyName) {
  return `بيانات العامل كاملة:
الاسم: ${w.name}
التليفون: ${w.phone || '—'}
الرقم القومي: ${w.national_id || '—'}
المهنة: ${w.job || '—'}
الشركة: ${companyName || '—'}
تاريخ بداية الشغل: ${w.start_date}
الحالة: ${w.status === 'left' ? 'مشي' + (w.left_date ? ' بتاريخ ' + w.left_date : '') : 'شغال'}
${w.notes ? 'ملاحظات: ' + w.notes : ''}`.trim();
}

function companyStats(store, c) {
  const ws = store.listWorkers().filter((w) => String(w.company_id) === String(c.id));
  const supplied = ws.length;
  const active = ws.filter((w) => w.status === 'active').length;
  const left = supplied - active;
  const income = (c.fee_per_worker || 0) * supplied;
  const expenses = store.listExpenses()
    .filter((e) => String(e.company_id) === String(c.id))
    .reduce((s, e) => s + (e.amount || 0), 0);
  return { workers: ws, supplied, active, left, income, expenses, net: income - expenses };
}

export function companyMatches(textNorm, name) {
  const n = normAr(name);
  if (!n) return false;
  if (textNorm.includes(n)) return true;
  // Also match on the distinctive part: strip a leading "شركة" and try the
  // remaining name, and the first distinctive word (e.g. "النسور" for
  // "شركة النسور للأمن").
  const stripped = n.replace(/^شركه\s+/, '').trim();
  if (stripped && textNorm.includes(stripped)) return true;
  const first = stripped.split(' ').filter(Boolean)[0];
  if (first && first.length >= 3 && textNorm.includes(first)) return true;
  return false;
}

function findCompany(store, textNorm) {
  const all = store.listCompanies().slice().sort((a, b) => b.name.length - a.name.length);
  for (const c of all) {
    const n = normAr(c.name);
    if (n && textNorm.includes(n)) return c;
  }
  for (const c of all) {
    if (companyMatches(textNorm, c.name)) return c;
  }
  return null;
}

function findWorkersByName(store, textNorm) {
  const all = store.listWorkers();
  // exact normalized full-name containment first, then first-two-names
  const exact = all.filter((w) => normAr(w.name) && textNorm.includes(normAr(w.name)));
  if (exact.length) return exact;
  const scored = all
    .map((w) => {
      const parts = normAr(w.name).split(' ').filter(Boolean);
      const first2 = parts.slice(0, 2).join(' ');
      return { w, score: first2 && textNorm.includes(first2) ? 2 : parts[0] && textNorm.includes(parts[0]) ? 1 : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.map((x) => x.w);
}

function extractDigits(text) {
  const d = (text.match(/[0-9٠-٩]+/g) || []).join('');
  const latin = d.replace(/[٠-٩]/g, (ch) => '٠١٢٣٤٥٦٧٨٩'.indexOf(ch));
  return latin.replace(/\D/g, '');
}

// Main entry: (store, { text, photoHash, ctx }) -> { reply, worker?, ctx }
// ctx is per-chat-session state kept by the caller: which company was last
// handed out to call, and which ones were already suggested this session,
// so «اتعاقدنا» / «لا ما اتعاقدناش» after a call lands on the right company
// and the same number is not handed out twice in one session.
export async function handleAssistant(store, input) {
  const ctx = {
    lastSuggestedId: input.ctx?.lastSuggestedId || null,
    suggestedIds: Array.isArray(input.ctx?.suggestedIds) ? [...input.ctx.suggestedIds] : [],
  };
  const res = await handleAssistantInner(store, input, ctx);
  return { ...res, ctx };
}

async function handleAssistantInner(store, input, ctx) {
  const raw = (input.text || '').trim();
  const text = normAr(raw);
  const photoHash = input.photoHash || null;

  // 1) ID-photo lookup by fingerprint
  if (photoHash) {
    const w = store.findWorkerByIdPhotoHash(photoHash);
    if (w) {
      const c = store.getCompany(w.company_id);
      return { reply: 'لقيته من صورة البطاقة 👇\n' + workerFull(w, c?.name), worker: w };
    }
    return { reply: 'صورة البطاقة دي مش متسجلة عندي لأي عامل. اتأكد إنها نفس صورة البطاقة اللي اتسجلت وقت تسجيل العامل، أو ابحث بالاسم أو رقم التليفون.' };
  }

  // 2) Phone lookup (a phone number in the message)
  const digits = extractDigits(raw);
  if (/^(01[0-9]{9}|[0-9]{10,11})$/.test(digits) && digits.length >= 10) {
    const tail = digits.slice(-9);
    const w = store.listWorkers().find((x) => (x.phone || '').replace(/\D/g, '').slice(-9) === tail);
    if (w) {
      const c = store.getCompany(w.company_id);
      return { reply: `الرقم ${digits} بتاع 👇\n` + workerFull(w, c?.name), worker: w };
    }
    return { reply: `الرقم ${digits} مش متسجل عندي لأي عامل.` };
  }

  if (!text) {
    return { reply: helpText() };
  }

  const has = (...words) => words.some((w) => text.includes(normAr(w)));

  // 3) Mark worker as left: "العامل فلان مشي"
  if (has('مشي', 'مشى', 'ساب الشغل', 'ترك الشغل')) {
    const matches = findWorkersByName(store, text);
    const active = matches.filter((w) => w.status === 'active');
    if (!matches.length) return { reply: 'مفيش عامل بالاسم ده عندي. ابعت الاسم كامل أو رقم تليفونه.' };
    if (matches.length > 1 && active.length > 1) {
      const names = matches.map((w) => w.name).join('، ');
      return { reply: `فيه أكتر من عامل بالاسم ده: ${names}. ابعت الاسم كامل أو رقم التليفون عشان أسجل الصح ومغلطش.` };
    }
    const w = active[0] || matches[0];
    if (w.status === 'left') return { reply: `${w.name} متسجل أصلاً إنه مشي${w.left_date ? ' بتاريخ ' + w.left_date : ''}.` };
    const c = store.getCompany(w.company_id);
    const today = todayISO();
    await store.updateWorker(w.id, { status: 'left', left_date: today });
    return { reply: `تمام ✅ سجلت إن ${w.name} مشي من شركة ${c?.name || ''} بتاريخ ${today}. بياناته محفوظة ومتحذفتش، وهتلاقيه في قائمة «المشيوا».` };
  }

  // 4) Payment status: "قبضنا من شركة X" / "لسه ما قبضناش من شركة X"
  if (has('قبضنا', 'قبضنا من', 'ما قبضناش', 'لسه ما قبضنا')) {
    const c = findCompany(store, text);
    if (!c) return { reply: 'من أنهو شركة؟ اكتب اسم الشركة مع الرسالة.' };
    const collected = has('قبضنا') && !has('ما قبضناش', 'لسه ما قبضنا');
    const today = todayISO();
    await store.updateCompany(c.id, {
      payment_status: collected ? 'collected' : 'not_collected',
      collected_at: collected ? today : null,
    });
    const st = companyStats(store, { ...c, payment_status: collected ? 'collected' : 'not_collected' });
    return { reply: collected
      ? `تمام ✅ سجلت إننا قبضنا من شركة ${c.name} بتاريخ ${today}. المستحق كان ${fmtMoney(st.income)} على ${st.supplied} عامل.`
      : `تمام، سجلت إننا لسه ما قبضناش من شركة ${c.name}. المستحق عليها ${fmtMoney(st.income)} على ${st.supplied} عامل.` };
  }

  // 4a) How many companies have we NOT contracted with yet?
  // "في كام شركة ما اتعاقدناش معها لسه؟"
  if (has('كام') && has('ما اتعاقدناش', 'ما تعاقدناش', 'ما تعقدناش', 'اتعاقدناش', 'تعاقدناش', 'تعقدناش', 'مش متعاقدين', 'لسه ما اتعاقدنا', 'لسه ما تعاقدنا', 'لسه ما تعقدنا')) {
    const cs = store.listCompanies();
    const notContacted = cs.filter((c) => c.status === 'not_contacted').length;
    const responded = cs.filter((c) => c.status === 'responded').length;
    const total = notContacted + responded;
    if (!total) return { reply: 'اتعاقدنا مع كل الشركات اللي عندنا 🎉 مفيش شركة فاضلة.' };
    return { reply: `لسه ${total} شركة ما اتعاقدناش معاهم:
• ${notContacted} لسه ما توصلناش معاهم خالص
• ${responded} استجابت ولسه ما اتعاقدناش
قولي «ابعتلي رقم شركة أكلمها» وأنا أديك رقم تكلمه، وبعد المكالمة قولي اتعاقدنا ولا لا.` };
  }

  // 4b) Hand out a company phone number to call:
  // "ابعتلي رقم من الشركات اللي ما اتعاقدناش معها" / "ابعتلي رقم شركة أكلمها"
  // / "رقم تاني" / "اللي بعدها". If a company is named, give its number.
  if ((has('ابعت', 'ابعث', 'هات', 'اديني', 'عايز', 'عاوز') && has('رقم') && has('شركة', 'شركات', 'اكلم', 'أكلم', 'نكلم')) ||
      has('رقم تاني', 'اللي بعدها', 'اكلم مين', 'أكلم مين', 'نكلم مين')) {
    const named = findCompany(store, text);
    if (named && !has('الشركات اللي', 'شركات ما', 'من الشركات')) {
      ctx.lastSuggestedId = named.id;
      if (!ctx.suggestedIds.includes(named.id)) ctx.suggestedIds.push(named.id);
      return { reply: `شركة ${named.name}:
• الرقم: ${named.phone || 'مفيش رقم متسجل لها'}
${named.contact_name ? `• المسؤول: ${named.contact_name}\n` : ''}${named.address ? `• العنوان: ${named.address}\n` : ''}• الحالة: ${STATUS_AR[named.status] || named.status}
بعد المكالمة قولي «اتعاقدنا» أو «لا ما اتعاقدناش» وأنا أسجلها.` };
    }
    const poolAll = store.listCompanies().filter((c) => c.status === 'not_contacted');
    if (!poolAll.length) {
      const responded = store.listCompanies().filter((c) => c.status === 'responded').length;
      return { reply: responded
        ? `مفيش شركات فاضلة ما توصلناش معاها — كلهم اتكلمنا معاهم. فاضل ${responded} شركة استجابت ولسه ما اتعاقدناش، دول محتاجين متابعة.`
        : 'مفيش شركات فاضلة نكلمها — اتعاقدنا مع الكل 🎉' };
    }
    let pool = poolAll.filter((c) => !ctx.suggestedIds.includes(c.id));
    let restarted = false;
    if (!pool.length) { pool = poolAll; ctx.suggestedIds = []; restarted = true; }
    const withPhone = pool.filter((c) => (c.phone || '').replace(/\D/g, '').length >= 8);
    const pick = (withPhone.length ? withPhone : pool)[0];
    ctx.lastSuggestedId = pick.id;
    ctx.suggestedIds.push(pick.id);
    return { reply: `${restarted ? 'خلصنا اللي ما اتبعتوش في الجلسة دي، هنبدأ من الأول:\n' : ''}كلم الشركة دي 👇
• الاسم: ${pick.name}
• الرقم: ${pick.phone || 'مفيش رقم متسجل لها'}
${pick.contact_name ? `• المسؤول: ${pick.contact_name}\n` : ''}${pick.address ? `• العنوان: ${pick.address}\n` : ''}لسه فاضل ${poolAll.length} شركة ما توصلناش معاهم.
بعد المكالمة قولي «اتعاقدنا» أو «لا ما اتعاقدناش» وأنا أسجلها على طول. ولو عايز رقم تاني قولي «رقم تاني».` };
  }

  // 4c) Report back after a call: NOT contracted.
  // "لا ما اتعاقدناش" (about the last suggested company, or a named one).
  if (has('ما اتعاقدناش', 'ما تعاقدناش', 'ما تعقدناش', 'اتعاقدناش', 'تعاقدناش', 'تعقدناش', 'مش هنتعاقد', 'رفضوا', 'مش عايزين يتعاقدوا') && !has('كام')) {
    const named = findCompany(store, text);
    const c = named || (ctx.lastSuggestedId ? store.getCompany(ctx.lastSuggestedId) : null);
    if (!c) return { reply: 'أنهو شركة اللي ما اتعاقدتوش معاها؟ اكتب اسمها، أو اطلب مني رقم شركة الأول بـ«ابعتلي رقم شركة أكلمها».' };
    if (c.status === 'contracted') return { reply: `شركة ${c.name} متسجلة عندي إننا اتعاقدنا معاها أصلاً. لو ده غلط قولي وأنا أصلحه.` };
    await store.updateCompany(c.id, { status: 'responded' });
    if (String(ctx.lastSuggestedId) === String(c.id)) ctx.lastSuggestedId = null;
    const left = store.listCompanies().filter((x) => x.status === 'not_contacted').length;
    return { reply: `تمام، سجلت شركة ${c.name} إنها استجابت بس لسه ما اتعاقدناش، ومش هبعت رقمها تاني في اللي لسه ما توصلناش.
لسه فاضل ${left} شركة ما توصلناش معاهم. قولي «ابعتلي رقم شركة أكلمها» لو عايز تكمل.` };
  }

  // 4d) Mark company as contracted: "اتعاقدنا مع شركة X و Y" (also "تقعدنا"),
  // or a bare "اتعاقدنا" right after a suggested number (uses ctx), and
  // optionally set the deal: "هنورد لها 20 فرد الفرد ب 200 جنيه".
  if (has('اتعاقدنا مع', 'تعاقدنا مع', 'تقعدنا مع', 'تقعدنا', 'تعاقدنا', 'اتفقنا مع', 'اتعاقدنا', 'تعقدنا', 'اتعقدنا') &&
      !has('ما اتعاقدناش', 'ما تعاقدناش', 'ما تعقدناش', 'اتعاقدناش', 'تعاقدناش', 'تعقدناش')) {
    const all = store.listCompanies();
    let matched = all.filter((c) => companyMatches(text, c.name));
    if (!matched.length && ctx.lastSuggestedId) {
      const c = store.getCompany(ctx.lastSuggestedId);
      if (c) matched = [c];
    }
    if (!matched.length) return { reply: 'مع أنهو شركة؟ اكتب اسم الشركة مع الرسالة — مثال: «اتعاقدنا مع شركة النور». أو اطلب رقم شركة تكلمها الأول.' };
    const today = todayISO();
    // Extract deal terms: "20 فرد" (count) and "200 جنيه" (fee per worker).
    const countM = raw.match(/(\d+)\s*(فرد|عامل|شخص)/);
    const feeM = raw.match(/(\d+)\s*(جنيه|ج\.م|جنيه مصري)/);
    const fee = feeM ? Number(feeM[1]) : null;
    const count = countM ? Number(countM[1]) : null;
    for (const c of matched) {
      const fields = { status: 'contracted', contracted_at: today };
      if (fee) fields.fee_per_worker = fee;
      if (count) fields.requested_count = count;
      await store.updateCompany(c.id, fields);
      if (String(ctx.lastSuggestedId) === String(c.id)) ctx.lastSuggestedId = null;
    }
    const terms = (count || fee)
      ? ` — هنورد ${count || '؟'} فرد، الفرد بـ ${fee ? fmtMoney(fee) : '؟'}`
      : '';
    const left = store.listCompanies().filter((x) => x.status === 'not_contacted').length;
    return { reply: `تمام ✅ سجلت إننا اتعاقدنا مع ${matched.map((c) => c.name).join(' و ')} بتاريخ ${today}${terms}.
لسه فاضل ${left} شركة ما توصلناش معاهم.` };
  }

  // 4e) Mark company as responded: "استجابت شركة النور" / "كلمتهم" (ctx).
  if ((has('استجابت', 'ردت علينا', 'ردوا علينا', 'كلمتهم', 'كلمته') && !has('كام'))) {
    const named = findCompany(store, text);
    const c = named || (ctx.lastSuggestedId ? store.getCompany(ctx.lastSuggestedId) : null);
    if (c && c.status !== 'contracted') {
      await store.updateCompany(c.id, { status: 'responded' });
      if (String(ctx.lastSuggestedId) === String(c.id)) ctx.lastSuggestedId = null;
      return { reply: `تمام ✅ سجلت شركة ${c.name} إنها استجابت. لما تتعاقدوا قولي «اتعاقدنا مع ${c.name}».` };
    }
    if (c && c.status === 'contracted') return { reply: `شركة ${c.name} متعاقدين معاها أصلاً ✅` };
  }

  // 5) How many sections? "عندي كام قسم"
  if (has('كام قسم', 'عدد الاقسام', 'الاقسام')) {
    const ws = store.listWorkers();
    const cs = store.listCompanies().filter((c) => ws.some((w) => String(w.company_id) === String(c.id)));
    if (!cs.length) return { reply: 'لسه مفيش أقسام — مفيش عمال متسجلين. ابعت أول عامل وهعمل قسم شركته أوتوماتيك.' };
    const lines = cs.map((c) => `• ${c.name}: ${ws.filter((w) => String(w.company_id) === String(c.id)).length} عامل`).join('\n');
    return { reply: `عندك ${cs.length} قسم، وفيهم ${ws.length} عامل:\n${lines}` };
  }

  // 6) Contracted companies count
  if (has('متعاقدين مع كام', 'كام شركة متعاقدين', 'الشركات المتعاقد معاها')) {
    const cs = store.listCompanies().filter((c) => c.status === 'contracted');
    if (!cs.length) return { reply: 'لسه متعاقدين مع ولا شركة.' };
    return { reply: `متعاقدين مع ${cs.length} شركة: ${cs.map((c) => c.name).join('، ')}.` };
  }

  // 7) Not contacted yet
  if (has('لسه كام شركة', 'ما توصلناش', 'لسه ما توصلنا', 'لم نتواصل')) {
    const cs = store.listCompanies().filter((c) => c.status === 'not_contacted');
    return { reply: `لسه ${cs.length} شركة ما توصلناش معاهم.` + (cs.length ? `\nأولهم: ${cs.slice(0, 10).map((c) => c.name).join('، ')}${cs.length > 10 ? '…' : ''}` : '') };
  }

  // 8) Responded count
  if (has('كام شركة استجابت', 'استجابت معانا', 'اللي استجابت')) {
    const cs = store.listCompanies().filter((c) => c.status === 'responded');
    return { reply: `${cs.length} شركة استجابت معانا.` + (cs.length ? ` (${cs.map((c) => c.name).join('، ')})` : '') };
  }

  // 9) Company workers list: "عمال شركة X" / "مين في شركة X"
  if (has('عمال شركة', 'مين في شركة', 'الناس اللي في شركة', 'بيانات اللي في شركة', 'اللي شغالين في شركة')) {
    const c = findCompany(store, text);
    if (!c) return { reply: 'أنهو شركة؟ اكتب اسمها.' };
    const st = companyStats(store, c);
    if (!st.workers.length) return { reply: `شركة ${c.name} مفيهاش عمال متسجلين لسه.` };
    return { reply: `عمال شركة ${c.name} (${st.supplied} عامل — ${st.active} شغال، ${st.left} مشي):\n` + st.workers.map(workerLine).join('\n') };
  }

  // 10) Company money summary
  if (has('المستحق', 'وردنا', 'المكسب', 'قبضنا', 'حساب شركة')) {
    const c = findCompany(store, text);
    if (!c) return { reply: 'أنهو شركة؟ اكتب اسمها.' };
    const st = companyStats(store, c);
    return { reply: `شركة ${c.name}:
• المطلوب: ${c.requested_count || 0} عامل
• وردنا لها: ${st.supplied} عامل (${st.active} شغال، ${st.left} مشي)
• المبلغ على العامل: ${fmtMoney(c.fee_per_worker)}
• المستحق: ${fmtMoney(st.income)}
• المصروفات عليها: ${fmtMoney(st.expenses)}
• الصافي: ${fmtMoney(st.net)}
• القبض: ${PAY_AR[c.payment_status] || 'لسه ما قبضناش'}${c.collected_at ? ' بتاريخ ' + c.collected_at : ''}` };
  }

  // 11) Worker lookup by name
  {
    const matches = findWorkersByName(store, text);
    if (matches.length === 1) {
      const w = matches[0];
      const c = store.getCompany(w.company_id);
      return { reply: workerFull(w, c?.name), worker: w };
    }
    if (matches.length > 1) {
      return { reply: `لقيت ${matches.length} عمال بالاسم ده:\n` + matches.map((w) => `• ${w.name} — ${w.phone}`).join('\n') + '\nابعت الاسم كامل أو رقم التليفون.' };
    }
  }

  // 12) Expenses summary
  if (has('المصروفات', 'صرفنا', 'مصروف', 'الاعلانات المموله', 'اعلانات مموله')) {
    const m = new Date().toISOString().slice(0, 7);
    const ex = store.listExpenses();
    const month = ex.filter((e) => (e.date || '').slice(0, 7) === m).reduce((s, e) => s + (e.amount || 0), 0);
    const total = ex.reduce((s, e) => s + (e.amount || 0), 0);
    const byCat = {};
    for (const e of ex) byCat[e.category] = (byCat[e.category] || 0) + (e.amount || 0);
    const lines = Object.entries(byCat).sort((a, b) => b[1] - a[1])
      .map(([cat, s]) => `• ${CATEGORY_AR[cat] || cat}: ${fmtMoney(s)}`).join('\n');
    return { reply: `المصروفات:
• الشهر ده: ${fmtMoney(month)}
• الإجمالي: ${fmtMoney(total)}
${lines || 'لسه مفيش مصروفات متسجلة.'}` };
  }

  // 13) Net / inventory
  if (has('الصافي', 'الجرد', 'الدخل', 'الارباح')) {
    const ws = store.listWorkers();
    const cs = store.listCompanies();
    let income = 0;
    for (const c of cs) {
      const n = ws.filter((w) => String(w.company_id) === String(c.id)).length;
      income += (c.fee_per_worker || 0) * n;
    }
    const expenses = store.listExpenses().reduce((s, e) => s + (e.amount || 0), 0);
    const active = ws.filter((w) => w.status === 'active').length;
    const left = ws.length - active;
    return { reply: `الجرد:
• الشركات: ${cs.length} (اتعاقدنا مع ${cs.filter((c) => c.status === 'contracted').length}، استجابت ${cs.filter((c) => c.status === 'responded').length}، لسه ${cs.filter((c) => c.status === 'not_contacted').length})
• العمال: ${ws.length} (${active} شغال، ${left} مشي)
• الدخل المستحق: ${fmtMoney(income)}
• المصروفات: ${fmtMoney(expenses)}
• الصافي: ${fmtMoney(income - expenses)}` };
  }

  // 14) List companies
  if (has('الشركات', 'اسماء الشركات')) {
    const cs = store.listCompanies();
    if (!cs.length) return { reply: 'لسه مفيش شركات متسجلة.' };
    return { reply: `الشركات (${cs.length}):\n` + cs.map((c) => `• ${c.name} — ${STATUS_AR[c.status] || c.status}`).join('\n') };
  }

  // 15) Get a worker's info + ID photo ("ابعت صورة بطاقة عامل عشان أجيب
  // بياناته", "ابعتلي بيانات عامل") — the user registered the worker and
  // sent the ID photo; now he wants the full file back, photo included.
  // If there is exactly one worker, send him right away, no questions.
  if ((has('ابعت', 'ابعث', 'هات', 'عايز', 'عاوز') && has('صوره', 'صورة', 'بطاقه', 'بطاقة') && has('بيانات', 'معلومات')) ||
      ((has('ابعتلي', 'ابعت', 'هاتلي', 'هات') || has('عايز', 'عاوز')) && has('بيانات', 'معلومات') && has('عامل'))) {
    const ws = store.listWorkers();
    if (!ws.length) return { reply: 'لسه مفيش عمال متسجلين.' };
    if (ws.length === 1) {
      const w = ws[0];
      const c = store.getCompany(w.company_id);
      return { reply: 'دي بياناته كاملة بصورة البطاقة 👇\n' + workerFull(w, c?.name), worker: w };
    }
    return { reply: `عندي ${ws.length} عمال. قولي اسم العامل أو رقم تليفونه، أو ابعت صورة بطاقته، وأنا أبعتلك بياناته وصورته:\n` + ws.map((w) => `• ${w.name} — ${w.phone || 'بدون تليفون'}`).join('\n') };
  }

  return { reply: 'مفهمتش السؤال. جرّب واحد من دول:\n• «كام شركة ما اتعاقدناش معها لسه؟»\n• «ابعتلي رقم شركة أكلمها» — وبعد المكالمة قولي «اتعاقدنا» أو «لا ما اتعاقدناش»\n• «عندي كام قسم؟»\n• «عمال شركة النسور للأمن»\n• «العامل محمد أحمد» أو ابعت رقم تليفونه\n• «متعاقدين مع كام شركة؟»\n• «اتعاقدنا مع شركة النور»\n• «شركة النور: المستحق كام؟»\n• «محمد أحمد مشي»\n• «قبضنا من شركة النور»\n• «الجرد» أو «الصافي»\n• ابعت صورة بطاقة عامل عشان أجيب بياناته' };
}

export function helpText() {
  return `أنا مساعد نظام شركة الرحمة لتوريد العمالة. اكتب سؤالك بإيدك زي ما تحب، واسألني:
• «كام شركة ما اتعاقدناش معها لسه؟»
• «ابعتلي رقم شركة أكلمها» — أديك رقم، وبعد المكالمة قولي «اتعاقدنا» أو «لا ما اتعاقدناش» وأنا أسجلها
• «عندي كام قسم؟»
• «عمال شركة النسور للأمن»
• اسم عامل أو رقم تليفونه — أجيب ملفه كامل
• ابعت صورة بطاقة — أجيب بيانات صاحبها
• «متعاقدين مع كام شركة؟» / «لسه كام شركة ما توصلناش؟»
• «اتعاقدنا مع شركة النور» — عشان تسجل التعاقد
• «شركة النور: المستحق كام؟»
• «محمد أحمد مشي»
• «قبضنا من شركة النور»
• «الجرد» أو «الصافي» أو «المصروفات»`;
}
