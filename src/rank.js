const char = (code, raw) => (code <= 0x10ffff ? String.fromCodePoint(code) : raw);
export const entities = (text) => text.replace(/&#x([0-9a-f]+);/gi, (raw, hex) => char(parseInt(hex, 16), raw)).replace(/&#(\d+);/g, (raw, dec) => char(Number(dec), raw));
export const israelDate = (date = new Date()) => date.toLocaleString("sv-SE", { timeZone: "Asia/Jerusalem" }).slice(0, 10);
export const daysAgo = (days) => israelDate(new Date(Date.now() - days * 86_400_000));
export const cents = (n) => Math.round(n * 100) / 100;
// "מקדונלדס" should find "מקדונלד'ס": quotes and geresh are dropped before matching.
const fold = (text) => entities(String(text ?? "")).toLowerCase().replace(/['"`׳״]/g, "");
// ₪ stays a word, so "100 ₪ לוולט" doesn't read as a number right before the name.
const words = (text) => fold(text).replace(/₪/g, " ₪ ").split(/[^\p{L}\p{N}₪]+/u).filter(Boolean);

// Names a shop goes by in Hebrew and in English: a search for either matches both.
const BRANDS = [
  ["וולט", "wolt"],
  ["תן ביס", "10bis", "ten bis"],
  ["סינמה סיטי", "cinema city"],
  ["הוט סינמה", "hot cinema"],
  ["יס פלאנט", "yes planet"],
  ["שופרסל", "shufersal"],
  ["רמי לוי", "rami levy"],
  ["ויקטורי", "victory"],
  ["קרפור", "carrefour"],
  ["יוחננוף", "yochananof"],
  ["טיב טעם", "tiv taam"],
  ["סופר פארם", "super pharm", "superpharm"],
  ["גוד פארם", "good pharm"],
  ["איקאה", "ikea"],
  ["הום סנטר", "home center"],
  ["מקדונלדס", "mcdonalds"],
  ["נייקי", "nike"],
  ["אדידס", "adidas"],
  ["זארה", "zara"],
  ["קסטרו", "castro"],
  ["נטפליקס", "netflix"],
  ["סטימצקי"],
  ["רולדין"],
];

function aliases(query) {
  const q = words(query).join(" ");
  return BRANDS.find((names) => names.some((n) => words(n).join(" ") === q)) ?? [query];
}

// A Hebrew word may carry one or two prefix letters: "בסינמה", "לוולט", "ובסינמה".
const wordIs = (w, t) => w === t || (/[א-ת]/.test(t) && w.endsWith(t) && /^[והבלמשכ]{1,2}$/.test(w.slice(0, -t.length)));
// Real names one letter from a listed one. "ויקטוריה" also covers "ויקטוריה סיקרט".
const NOT_GUESSED = ["castor", "victor", "astro", "גוד פארק", "ויקטוריה"];

/** Exactly one letter added, dropped or changed, or two neighbours swapped. */
function oneTypo(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (a[i] === b[i]) i++;
  const rest = (x, y) => a.slice(x) === b.slice(y);
  return rest(i + 1, i + 1) || rest(i + 1, i) || rest(i, i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && rest(i + 2, i + 2));
}

const letters = (words) => words.join("").length;

/** The query with one mistyped shop name put right, or null when there is nothing safe to correct. */
export function correctName(query) {
  const typed = [...String(query).matchAll(/[\p{L}\p{N}₪'"`׳״]+/gu)].map((m) => ({ word: fold(m[0]), from: m.index, to: m.index + m[0].length })).filter((t) => t.word);
  const names = BRANDS.flatMap((entry) => entry.map((name) => ({ entry, name, parts: words(name) })));
  const known = [...names.map((n) => n.parts), ...NOT_GUESSED.map(words)];
  for (const size of [...new Set(names.map((n) => n.parts.length))].sort((a, b) => b - a)) {
    for (let i = 0; i + size <= typed.length; i++) {
      const run = typed.slice(i, i + size).map((t) => t.word);
      if (letters(run) < 4 || known.some((parts) => parts.length === size && parts.every((t, j) => wordIs(run[j], t)))) continue;
      const hits = names.filter((n) => n.parts.length === size && letters(n.parts) >= 5 && oneTypo(run.join(" "), n.parts.join(" ")));
      if (new Set(hits.map((h) => h.entry)).size === 1) return query.slice(0, typed[i].from) + hits[0].name + query.slice(typed[i + size - 1].to);
    }
  }
  return null;
}

const isNumber = (w) => /^\d+$/.test(w);

/** Whether the title and brand together have every word of the query, in any order. */
export function holdsAllWords(offer, query) {
  const have = [...words(offer.title), ...words(offer.brand)];
  const wanted = words(query);
  return wanted.length > 0 && wanted.every((t) => have.some((w) => wordIs(w, t)));
}

/** Where the phrase's words first follow each other in the text, or -1. Right after a number it doesn't count: "12 וולט" is volts. */
function phraseAt(text, phrase) {
  for (let i = 0; i + phrase.length <= text.length; i++) {
    if (!phrase.every((t, j) => wordIs(text[i + j], t))) continue;
    if (i > 0 && isNumber(text[i - 1]) && !isNumber(phrase[0])) continue;
    return i;
  }
  return -1;
}

export const MATCH = ["", "details", "title", "brand"];

// "לרשת X", "ברשת חנויות X", "בסניפי X": the shop's own offer. Whole words, so "מברשת X" is not one.
const CHAIN = /^ו?(?:לרשת|ברשת)$/;
const afterShopWords = (title, at) => /^ו?(?:לרשת|ברשת|בסניפי)$/.test(title[at - 1]) || (title[at - 1] === "חנויות" && CHAIN.test(title[at - 2]));

/**
 * How well an offer matches the query, under any of its names: 3 the offer is for the brand (its brand field or title
 * starts with it, the title says "at/for" it: "בסינמה סיטי", "לוולט", "לרשת רמי לוי", or the Latin name is in the title), 2 the name
 * is elsewhere in the title ("כיסא אוכל וולט"), 1 in the details, or all its words are somewhere; 0 not at all (one
 * word of several, or part of a longer word like "וולטר").
 */
export function relevance(offer, query) {
  const title = words(offer.title);
  const details = words(offer.details);
  const brand = words(offer.brand);
  let best = 0;
  for (const phrase of aliases(query).map(words)) {
    if (!phrase.length) continue;
    const at = phraseAt(title, phrase);
    const atOrFor = at > 0 && (/[בל]/.test(title[at].slice(0, -phrase[0].length)) || afterShopWords(title, at));
    if (at === 0 || atOrFor || phraseAt(brand, phrase) === 0 || (at > 0 && phrase.every((t) => /^[a-z0-9]+$/.test(t)))) return 3;
    if (at > 0) best = Math.max(best, 2);
    else if (phraseAt(details, phrase) >= 0 || phraseAt(brand, phrase) > 0) best = Math.max(best, 1);
    else if (phrase.length > 1 && phrase.every((t) => [...title, ...details, ...brand].some((w) => wordIs(w, t)))) best = Math.max(best, 1);
  }
  return best;
}

const DAYS = { ראשון: "sunday", שני: "monday", שלישי: "tuesday", רביעי: "wednesday", חמישי: "thursday", שישי: "friday", שבת: "saturday" };
const DAY = Object.keys(DAYS).join("|");

const BUYING = "(?:בקנייה|בקניה|ברכישה|בהזמנה)";
const AMOUNT = String.raw`(\d+(?:\.\d+)?)(?!\d|\.\d|%)(?!\s*(?:כרטיסים|יחידות|פריטים|מוצרים|זוגות))`;
const MIN_SPEND = [
  String.raw`${BUYING}\s+(?:מעל|מינימלית(?:\s+של)?)\s*(?:ל-?\s*|-)?₪?\s*${AMOUNT}`,
  String.raw`מינימום\s+(?:ל-?\s*)?(?:קנייה|קניה|רכישה|הזמנה)(?:\s+של)?\s*:?\s*₪?\s*${AMOUNT}`,
  String.raw`${BUYING}\s+(?:ב-?\s*)?(?:₪\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:₪|ש"ח))\s*ומעלה`,
].map((source) => new RegExp(source));

// "זוגי" on these is a size, not two people. "פוך" takes no prefix, so "קפה הפוך" isn't one.
// A bed's size, not a number of people.
const BED_SIZE = String.raw`(?:מיטה|מיטת|מיטות)\s+זוגי(?:ת|ות)?`;
const BEDDING = new RegExp(
  String.raw`(?<![א-ת])(?:[והבלמשכ]{0,2}(?:מצעים|מצעי|סדין|סדינים|שמיכה|שמיכת|שמיכות|ציפה|ציפות|ציפית|ציפיות|כרית|כריות|מזרן|מזרון|כירבולית|כירבוליות|(?:כיסוי|מגן)\s+ל?מיטה|${BED_SIZE})|פוך)(?![א-ת])`,
);
// Also dropped from the text before counting people: the title may name the product and only the details the bed.
const BED = new RegExp(`(?<![א-ת])[והבלמשכ]{0,2}${BED_SIZE}(?![א-ת])`, "g");
// "יחיד/זוגי" is a choice of one or two.
const ONE = "ל?יחיד";
const TWO = "(?:ל?זוגית?|לזוג)";
const OR = String.raw`(?:\s*(?:[\\/|]|\p{Pd})\s*|\s+(?:ו\s*(?:[\\/]|\p{Pd})\s*)?או\s+)`;
const EITHER = new RegExp(`(?<![א-ת])(?:${ONE}${OR}${TWO}|${TWO}${OR}${ONE})(?![א-ת])`, "gu");

/** Terms the offer's own words state, as fields; a field is left out when the text doesn't say. */
export function terms(o) {
  // Cut, so a huge catalog text can't stall the regexes below.
  const text = `${o.title} ${o.details ?? ""}`.slice(0, 2000).replace(/[״”]/g, '"');
  const t = {};
  if (/אזל\s*מ?המלאי/.test(text)) t.in_stock = false;
  if (/לא\s+מוריד[הא]?\s+מ?זכאות/.test(text)) t.counts_toward_quota = false;
  const not = String.raw`(?<![א-ת])(?:ל?לא|אינו|אינה)\s+[^.·|]*`;
  if (new RegExp(`${not}(?:סופ"?ש|סוף\\s+שבוע|שישי|שבת)`).test(text)) t.weekend_ok = false;
  else if (/כולל\s+(?:סופ"?ש|סוף\s+שבוע)|שישי\s*,?\s*שבת|לכל\s+(?:ימות\s+)?השבוע/.test(text)) t.weekend_ok = true;
  if (new RegExp(`${not}\\sו?חג(?:ים)?(?![א-ת])`).test(text)) t.holidays_ok = false;
  else if (/(?:כולל[^.·|]*\s|שבת\s+)ו?חג(?:ים)?(?![א-ת])/.test(text)) t.holidays_ok = true;
  const only = text.match(new RegExp(`בימי\\s+((?:${DAY})(?:\\s*(?:,|ו-?|-)\\s*(?:${DAY}))*)\\s+בלבד`));
  if (only) t.valid_days = only[1].match(new RegExp(DAY, "g")).map((d) => DAYS[d]);
  // "עד 4 כרטיסים" is a cap on how many, not a package of four.
  const tickets = text.match(/(עד\s+)?(\d+)\s+כרטיסים/);
  const units = BEDDING.test(String(o.title)) ? 0 : (tickets && !tickets[1] && Number(tickets[2])) || (/זוגי|לזוג|1\+1/.test(text.replace(EITHER, " ").replace(BED, " ")) ? 2 : 0);
  if (units > 1) {
    t.units = units;
    if (o.pay) t.pay_per_person = cents(o.pay / units);
  }
  if (/מימוש\s+בקופה|בקופות/.test(text)) t.redeem = "box_office";
  else if (/בחירת\s+(?:כיסא|מושב|מקום)/.test(text)) t.redeem = "online_seat";
  else if (/מימוש\s+באפליקצי/.test(text)) t.redeem = "app";
  const fee = text.match(/ב?תוספת\s+(?:של\s+)?(?:₪\s*([\d.]+)|([\d.]+)\s*₪)/);
  if (fee) t.extra_fees = Number(fee[1] ?? fee[2]);
  const plainNumbers = text.replace(/(\d),(?=\d{3})/g, "$1");
  const spend = MIN_SPEND.map((re) => plainNumbers.match(re)).find(Boolean);
  if (spend) t.min_spend = Number(spend[1] ?? spend[2]);
  const excluded = text.match(/לא\s+כולל\s+([^.·|,]+)/)?.[1]?.trim();
  if (excluded && !/^(?:סופ"?ש|סוף\s+שבוע|חג)/.test(excluded)) t.exclusions = excluded;
  return t;
}

export const unavailable = (o) => o.in_stock === false || o.quota?.remaining === 0;

export function shekels(text) {
  const m = String(text ?? "").replace(/,/g, "").match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

/** A store's link, only if it is https on the store's domain (or a subdomain); otherwise the store's own page. */
export function storeUrl(link, home, domain) {
  if (typeof link !== "string" || !link) return home;
  try {
    const url = new URL(link, home);
    return url.protocol === "https:" && (url.hostname === domain || url.hostname.endsWith(`.${domain}`)) ? url.href : home;
  } catch {
    return home;
  }
}

// Pais and Hitechzone state the face value in the text: "שובר בשווי 200 ₪", "במקום 49 ₪".
export function faceValue(text) {
  const m = String(text ?? "").replace(/,/g, "").match(/(?:בשווי|במקום|שווי)\s*(?:של\s*)?₪?\s*(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

export function savingPct({ pay, gets }) {
  return pay > 0 && gets > pay ? Math.round(100 * (1 - pay / gets)) : null;
}

// ponytail: a store's "במקום" list price can be inflated (courses at 299 "instead of" 6,900); past 75% off, only a value
// the text states ("בשווי ₪100") is believed. Raise or drop the line if real deals get flagged.
const DOUBTFUL_PCT = 75;
const statedValue = (o) => Number(`${o.title} ${o.details ?? ""}`.replace(/,/g, "").match(/שווי\s*(?:של\s*)?₪?\s*(\d+(?:\.\d+)?)/)?.[1]);

// "19% הנחה" and "הנחה של 19%".
const PERCENT = /(\d+(?:\.\d+)?)\s*%/g;
// Words that make a discount not one for everyone: a ceiling or a range, some members or payers, a second item, a
// purchase it depends on, money back. One anywhere in the text is enough.
// ponytail: a word list that errs towards no saving ("יום שני" counts as a second item); add words as offers show them.
const CONDITION = new RegExp(
  String.raw`(?<![א-ת])ו?(?:` +
    [
      // "בתוקף עד" and "עד 31.12" say how long, not how much.
      String.raw`(?<!(?:תוקף|תקף)\s)עד(?!\s*(?:ה-?\s*)?\d{1,2}[./]\d{1,2}(?![\d.]*\s*%))`,
      String.raw`בין(?=\s*-?\d)`,
      "[בלמה]?(?:שני|שניה|שנייה|שלישי|שלישית)",
      "ל?(?:סטטוס|בעלי|מחזיקי|חברי|חברים|עמיתי|עמיתים|לקוחות|מנויים|מצטרפים|רוכשים|רוכשי|משלמים|משלמי|חיילים|סטודנטים)",
      "[לה](?:בעלי|מחזיקי|חברי|חברים|עמיתי|עמיתים|לקוחות|מנויים|מצטרפים|רוכשים|רוכשי|משלמים|משלמי|חיילים|סטודנטים)",
      // "על הפריט ה-2": the second item written with a number.
      String.raw`(?:[בלמ]?ה?(?:פריט|מוצר|כרטיס|זוג)|על)\s+ה[-־–]?\s*[2-9](?!\d|[./]\d)`,
      "בלבד|נוספת|מינימום|מעל|בקנייה|בקניה|ברכישה|בהזמנה|בקניית|ברכישת|בהזמנת|קנה|קנו",
      "בתשלום|בכפוף|בתנאי|החזר|זיכוי",
    ].join("|") +
    String.raw`)(?![א-ת])`,
);
const RANGE_BEFORE = /\d\s*%?\s*[-–]\s*$/;
const RANGE_AFTER = /^\s*[-–]\s*\d/;

/** The smallest percent off the text states for everyone, or null. */
function statedPercent(o) {
  const text = `${o.title} ${o.details ?? ""}`.slice(0, 2000);
  if (CONDITION.test(text)) return null;
  const found = [];
  for (const m of text.matchAll(PERCENT)) {
    const before = text.slice(Math.max(0, m.index - 30), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 60);
    const isDiscount = /^\s*הנחה(?![א-ת])/.test(after) || /הנחה\s*(?:של\s*)?$/.test(before);
    const n = Number(m[1]);
    if (isDiscount && n > 0 && n < 100 && !RANGE_BEFORE.test(before) && !RANGE_AFTER.test(after)) found.push(n);
  }
  return found.length ? Math.min(...found) : null;
}

/** saving_pct, and saving_doubtful when it is too big to take the list price's word for it. With no price at all, a percent the text states is the saving. */
export function saving(o) {
  if (o.pay == null && o.bonus_pay == null && !o.bonus_condition) {
    const percent = statedPercent(o);
    if (percent != null) return { saving_pct: percent, saving_percent_only: true, ...(percent > DOUBTFUL_PCT && { saving_doubtful: true }) };
  }
  const pct = savingPct(o);
  return pct > DOUBTFUL_PCT && statedValue(o) !== o.gets ? { saving_pct: pct, saving_doubtful: true } : { saving_pct: pct };
}

/** Bigger saving first; a doubtful one counts as unknown. */
export const bySaving = (a, b) => (b.saving_doubtful ? -1 : (b.saving_pct ?? -1)) - (a.saving_doubtful ? -1 : (a.saving_pct ?? -1));

// Words that say how or when a product is bought, not which one it is. "כרטיס" stays: popcorn is not a ticket with popcorn.
const NOT_THE_ITEM = [
  `בימי\\s+(?:${DAY})(?:\\s*(?:,|ו-?|-)\\s*(?:${DAY}))*\\s+בלבד`,
  String.raw`בחירת\s+(?:כיסא|מושב|מקום)(?:\s*/\s*שורה)?`,
  String.raw`ל?מימוש\s+(?:בקופה|בקופות|באפליקציה)`,
  String.raw`לכל\s+(?:ימות\s+)?השבוע`,
  String.raw`פריסה\s+ארצית`,
  String.raw`(?<![א-ת])ו?(?:(?:לרשת|ברשת)(?:\s+חנויות)?|בסניפי)(?![א-ת])`,
].map((source) => new RegExp(source, "g"));
const FILLER = new Set(["סרט", "לסרט", "כולל", "למימוש", "₪"]);
// On bedding these name the size of the product, so there they tell two items apart.
const SIZE = new Set(["יחיד", "ליחיד", "זוגי", "זוגית", "לזוג"]);
const SAME_WORD = { כרטיסים: "כרטיס", שתייה: "שתיה", ושתייה: "שתיה", ושתיה: "שתיה" };

/** The words of the title that say which product or ticket type the offer is. */
function coreWords(o, own) {
  const title = NOT_THE_ITEM.reduce((text, re) => text.replace(re, " "), fold(String(o.title ?? "").slice(0, 300)));
  const bedding = BEDDING.test(title);
  return new Set(
    words(title)
      .filter((w) => !own.some((t) => wordIs(w, t)) && !FILLER.has(w) && !(SIZE.has(w) && !bedding) && !(o.units && w === String(o.units)))
      .map((w) => SAME_WORD[w] ?? w),
  );
}

// "BHHV315B", "V8", "SV-25", "SV 25", and whatever follows "דגם"; some stores name the model only in the details.
// ponytail: Latin letters next to a number always count as a code; a wrong one only means no estimate.
const CODE = String.raw`[a-z0-9]+(?:\p{Pd}[a-z0-9]+)*`;
const joinCodes = (text) => text.replace(/([a-z])(?:\s*\p{Pd}\s*|\s+)(?=\d)/gu, "$1");
// "10bis", "3D", "4K", "500ml": digits then letters is a name, a format or a size, not which product it is.
const NOT_A_NUMBER = /(?<![a-z0-9]|[a-z0-9]\p{Pd})\d+[a-z]+(?![a-z0-9]|\p{Pd}[a-z0-9])/gu;
/** `drop` takes words out before joinCodes can glue them to a neighbour ("Nova 4K"). */
function modelCodes(o, drop) {
  const folded = fold(`${String(o.title ?? "").slice(0, 300)} . ${String(o.details ?? "").slice(0, 2000)}`);
  const text = joinCodes(drop ? folded.replace(drop, " . ") : folded);
  const mixed = (text.match(new RegExp(CODE, "gu")) ?? []).filter((w) => /[a-z]/.test(w) && /\d/.test(w));
  const named = [...text.matchAll(new RegExp(String.raw`דגם\s*:?\s*(${CODE})`, "gu"))].map((m) => m[1]);
  return new Set([...mixed, ...named].map((w) => w.replace(/\p{Pd}/gu, "")));
}

const sameSet = (a, b) => a.size === b.size && a.isSubsetOf(b);

/**
 * What tells which product an offer sells. Its numbers are the model codes and any number of 4 digits or more in the
 * title that is not a price, a value or a year.
 */
export function productOf(o) {
  const title = words(joinCodes(fold(String(o.title ?? "").slice(0, 300))));
  const bare = title.filter((w, i) => /^\d{4,}$/.test(w) && !/^20[2-4]\d$/.test(w) && Number(w) !== o.pay && Number(w) !== o.gets && title[i - 1] !== "₪" && title[i + 1] !== "₪");
  return { title: title.join(" "), words: new Set(title), brand: words(o.brand).join(" "), codes: modelCodes(o), numbers: new Set([...modelCodes(o, NOT_A_NUMBER), ...bare]) };
}

/**
 * Two stores' offers of one product: the same title, or the same product numbers and one title's words all in the
 * other's. A brand or model code that both state must agree.
 */
export function sameProduct(a, b) {
  if (a.brand && b.brand && a.brand !== b.brand) return false;
  if (a.codes.size && b.codes.size && !sameSet(a.codes, b.codes)) return false;
  if (a.title === b.title) return true;
  const [less, more] = a.words.size <= b.words.size ? [a, b] : [b, a];
  return less.numbers.size > 0 && sameSet(a.numbers, b.numbers) && less.words.size > 1 && less.words.isSubsetOf(more.words);
}

/** The same product or ticket type: equal core title words, model codes and, when both state one, brand. */
function sameItem(a, b, own) {
  const core = coreWords(a, own);
  return core.size > 0 && sameSet(core, coreWords(b, own)) && sameSet(modelCodes(a), modelCodes(b)) && (!a.brand || !b.brand || fold(a.brand) === fold(b.brand));
}

/**
 * An offer that names the brand but no face value (Pais's tickets) borrows one from a brand offer for the same item and
 * number of units, the lowest value when several state one.
 */
function estimateGets(offers, query) {
  const own = aliases(query).flatMap(words);
  const brand = offers.filter((o) => o.match === "brand");
  const known = brand.filter((o) => o.gets > 0);
  for (const o of brand.filter((o) => !o.gets && o.pay > 0)) {
    const values = known.filter((k) => (k.units ?? 1) === (o.units ?? 1) && sameItem(o, k, own)).map((k) => k.gets);
    const gets = Math.min(...values);
    if (values.length && gets > o.pay) Object.assign(o, { gets, gets_estimated: true, saving_pct: savingPct({ pay: o.pay, gets }) });
  }
}

/**
 * Best match to the query first (when one is given), sold-out or used-up (quota) offers last within it, then the highest saving;
 * offers without a known saving follow, cheapest first; unknown price last. maxPay is held against the conditional
 * price (bonus_pay) when there is one; the order never is.
 */
export function rank(offers, maxPay, query) {
  const fits = (price) => maxPay == null || price == null || price <= maxPay;
  const ranked = offers
    .filter((o) => fits(o.bonus_pay ?? o.pay))
    .map((o) => {
      const tier = query ? relevance(o, query) : 0;
      // An unknown pay isn't known to fit: only the conditional price does.
      const conditional = maxPay != null && o.bonus_pay != null && !(o.pay != null && o.pay <= maxPay);
      return [tier, { ...o, ...saving(o), ...(tier && { match: MATCH[tier] }), ...terms(o), ...(conditional && { max_pay_needs_condition: true }) }];
    });
  if (query) estimateGets(ranked.map(([, o]) => o), query);
  return ranked
    .sort(([ta, a], [tb, b]) => tb - ta || unavailable(a) - unavailable(b) || bySaving(a, b) || (a.pay ?? Infinity) - (b.pay ?? Infinity))
    .map(([, o]) => o);
}
