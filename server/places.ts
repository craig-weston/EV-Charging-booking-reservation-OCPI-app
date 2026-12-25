// Any UK place for the trip planners: a town on the map, a postcode (full, like NN4 7AB, or just
// its first half, like NN4), or a place name (a village, an industrial estate's town, a road), from
// postcodes.io: free, no key, Ordnance Survey and ONS open data.
//
//   GET /api/public/place?q={text}   → { name, lat, lon, source }
//
// Answers are kept for 30 days, here and in the store. The demo in the browser asks the deployment it
// runs on, like routes and prices. See docs/trip-planner.md.
import type { Ctx } from "./context";
import type { MarketDeps } from "./market";
import { CITIES } from "../src/map/ukmap";
import { getLive } from "./livekeys";

const POSTCODES = "https://api.postcodes.io";
const KEEP_MS = 30 * 864e5;
const TIMEOUT_MS = 8_000;
export const PLACE_ATTRIBUTION = "Places: postcodes.io (Ordnance Survey and ONS open data)";

export interface FoundPlace {
  /** How to show it: "NN4 7AB, Northampton", "Daventry, West Northamptonshire", "Leeds". */
  name: string;
  lat: number;
  lon: number;
  source: "town" | "postcode" | "outcode" | "place";
}

export class PlaceNotFound extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const FULL = /^([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})$/;
const OUTWARD = /^[A-Z]{1,2}\d[A-Z\d]?$/;
const norm = (s: string) => s.trim().replace(/\s+/g, " ");
const keyOf = (q: string) => `places/${q.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/ /g, "-").slice(0, 80)}`;
/** Great Britain and Northern Ireland, roughly: anything else isn't a planner's place. */
export const inUk = (lat: number, lon: number) => lat > 49.8 && lat < 60.9 && lon > -8.7 && lon < 1.9;

const memory = new Map<string, { at: number; place: FoundPlace }>();

/** A UK postcode, tidied: "nn47ab" → "NN4 7AB"; null if it isn't one. */
export function asPostcode(text: string): { full: string } | { outward: string } | null {
  const t = text.toUpperCase().replace(/[^A-Z0-9 ]/g, "").trim();
  const m = FULL.exec(t.replace(/\s+/g, ""));
  if (m) return { full: `${m[1]} ${m[2]}` };
  if (OUTWARD.test(t)) return { outward: t };
  return null;
}

// Settlements first: a search for "Daventry" should find the town, not Daventry Road.
const TYPE_RANK: Record<string, number> = { City: 0, Town: 1, "Suburban Area": 2, Village: 3, Hamlet: 4, "Other Settlement": 5 };

/** postcodes.io /places results → the best match for the text, or null. */
export function bestPlace(text: string, results: unknown): FoundPlace | null {
  const list = (Array.isArray(results) ? results : []) as { name_1?: string; latitude?: number; longitude?: number; local_type?: string; county_unitary?: string | null; district_borough?: string | null }[];
  const want = norm(text).toLowerCase();
  const ok = list.filter((r) => typeof r.name_1 === "string" && Number.isFinite(r.latitude) && Number.isFinite(r.longitude) && inUk(r.latitude!, r.longitude!));
  if (!ok.length) return null;
  const score = (r: (typeof ok)[number]) => (r.name_1!.toLowerCase() === want ? 0 : 100) + (TYPE_RANK[r.local_type ?? ""] ?? 20);
  const best = [...ok].sort((a, b) => score(a) - score(b))[0];
  const area = best.county_unitary ?? best.district_borough;
  return { name: area && area !== best.name_1 ? `${best.name_1}, ${area}` : best.name_1!, lat: best.latitude!, lon: best.longitude!, source: "place" };
}

async function get(d: MarketDeps, path: string): Promise<{ status: number; result: unknown }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await d.transport(new Request(`${POSTCODES}${path}`, { headers: { Accept: "application/json" }, signal: ctl.signal }));
    const j = (await res.json().catch(() => null)) as { result?: unknown } | null;
    return { status: res.status, result: j?.result ?? null };
  } catch {
    throw new PlaceNotFound("The place search didn't answer", 504);
  } finally { clearTimeout(timer); }
}

async function lookUp(d: MarketDeps, text: string): Promise<FoundPlace> {
  const pc = asPostcode(text);
  if (pc && "full" in pc) {
    const { status, result } = await get(d, `/postcodes/${encodeURIComponent(pc.full)}`);
    const r = result as { latitude?: number | null; longitude?: number | null; admin_district?: string | null; postcode?: string } | null;
    if (status === 404 || !r) throw new PlaceNotFound(`${pc.full} isn't a postcode we can find`, 404);
    if (r.latitude == null || r.longitude == null) throw new PlaceNotFound(`${pc.full} has no location on record`, 404);
    return { name: `${r.postcode ?? pc.full}${r.admin_district ? `, ${r.admin_district}` : ""}`, lat: r.latitude, lon: r.longitude, source: "postcode" };
  }
  if (pc && "outward" in pc) {
    const { status, result } = await get(d, `/outcodes/${encodeURIComponent(pc.outward)}`);
    const r = result as { latitude?: number | null; longitude?: number | null; admin_district?: string[] | null } | null;
    if (status === 404 || !r || r.latitude == null || r.longitude == null) throw new PlaceNotFound(`${pc.outward} isn't a postcode area we can find`, 404);
    const district = r.admin_district?.[0];
    return { name: `${pc.outward}${district ? `, ${district}` : ""}`, lat: r.latitude, lon: r.longitude, source: "outcode" };
  }
  const { result } = await get(d, `/places?q=${encodeURIComponent(text)}&limit=10`);
  const found = bestPlace(text, result);
  if (!found) throw new PlaceNotFound(`We couldn't find "${text}". Try a postcode or a nearby town.`, 404);
  return found;
}

/** Finds a UK place from what was typed. Towns on the map need no lookup. */
export async function findPlace(d: MarketDeps & { store?: Ctx["store"] }, raw: string | null): Promise<FoundPlace> {
  const text = norm(raw ?? "").slice(0, 100);
  if (text.length < 2) throw new PlaceNotFound("Type a town, a postcode or a place", 400);
  const town = CITIES.find((c) => c.name.toLowerCase() === text.toLowerCase());
  if (town) return { name: town.name, lat: town.lat, lon: town.lon, source: "town" };
  const key = keyOf(text);
  const now = d.now().getTime();
  const hit = memory.get(key);
  if (hit && now - hit.at < KEEP_MS) return hit.place;
  if (d.mode !== "live") {
    // The demo: ask the deployment it runs on.
    if (!d.marketUrl) throw new PlaceNotFound("Place search isn't available here: choose a town", 503);
    let res: Response;
    try { res = await d.transport(new Request(`${d.marketUrl.replace(/\/+$/, "")}/api/public/place?q=${encodeURIComponent(text)}`)); } catch { throw new PlaceNotFound("Place search isn't available here: choose a town", 503); }
    const j = (await res.json().catch(() => null)) as { data?: FoundPlace; error?: { message?: string } } | null;
    if (!res.ok || !j?.data) throw new PlaceNotFound(j?.error?.message ?? "Place search isn't available here: choose a town", res.ok ? 502 : res.status);
    memory.set(key, { at: now, place: j.data });
    return j.data;
  }
  const stored = d.store ? await getLive<{ at: number; place: FoundPlace }>(d.store, key).catch(() => null) : null;
  if (stored && now - stored.at < KEEP_MS) { memory.set(key, stored); return stored.place; }
  const place = await lookUp(d, text);
  if (!inUk(place.lat, place.lon)) throw new PlaceNotFound("That place isn't in the UK", 404);
  const entry = { at: now, place };
  memory.set(key, entry);
  if (memory.size > 500) memory.delete(memory.keys().next().value!);
  if (d.store) await d.store.putLive({ [key]: entry }).catch(() => undefined);
  return place;
}
