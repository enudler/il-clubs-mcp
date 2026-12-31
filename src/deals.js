import fs from "node:fs";
import path from "node:path";
import { daysAgo, israelDate, saving } from "./rank.js";

const FRESH_MS = 24 * 3_600_000;
const FORGET_DAYS = 30;
const file = () => path.join(process.env.DATA_DIR || "data", "deals-seen.json");
const listed = new Map();

/** One deal per offer_id, from [section, offers] lists, with every section that lists it. */
export function inSections(lists) {
  const byId = new Map();
  for (const [section, offers] of lists) {
    for (const o of offers) {
      if (!byId.has(o.offer_id)) byId.set(o.offer_id, { ...o, sections: [] });
      byId.get(o.offer_id).sections.push(section);
    }
  }
  return [...byId.values()];
}

function loadSeen() {
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8"));
  } catch {
    return {};
  }
}

/**
 * A club's deals as it lists them now, each with the day this server first saw it. A club's first listing is the
 * baseline (first_seen null), so a new install doesn't call everything new. A deal that drops off the list keeps its day
 * for 30 days, so a listing that comes back partial doesn't make the rest new again.
 */
export async function dealsOf(source, { fresh = false } = {}) {
  const kept = listed.get(source.id);
  if (!fresh && kept && Date.now() - kept.at < FRESH_MS) return kept.entry;
  const deals = await source.deals();
  if (!deals.length) throw new Error(`${source.name} listed no deals; try later`);
  const seenAll = loadSeen();
  const before = seenAll[source.id];
  const today = israelDate();
  const seen = Object.fromEntries(Object.entries(before ?? {}).filter(([, s]) => s.last >= daysAgo(FORGET_DAYS)));
  for (const d of deals) seen[d.offer_id] = { first: !before ? null : d.offer_id in seen ? seen[d.offer_id].first : today, last: today };
  seenAll[source.id] = seen;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(seenAll));
  // A source that lists from its own cache says when that was read.
  const entry = { checked_at: deals.checked_at ?? new Date().toISOString(), deals: deals.map(({ account, ...d }) => ({ sections: [], ...d, ...saving(d), first_seen: seen[d.offer_id].first })) };
  listed.set(source.id, { at: Date.now(), entry });
  return entry;
}

/** Re-reads every ready club's deals on a timer, so a deal's first_seen is the day it appeared even when nobody asked. */
export function refreshDeals(sources) {
  const hours = Math.min(168, Number(process.env.CLUBS_DEALS_REFRESH_HOURS ?? 12));
  if (!(hours >= 1)) return;
  const run = () => {
    for (const s of sources.filter((s) => s.deals && s.status().ready !== false)) dealsOf(s, { fresh: true }).catch((e) => console.error(`deals ${s.id}: ${e.message}`));
  };
  setTimeout(run, 60_000).unref();
  setInterval(run, hours * 3_600_000).unref();
}
