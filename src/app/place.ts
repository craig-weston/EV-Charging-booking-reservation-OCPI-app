// Any UK place for the trip planners: a town on the map straight away, or a postcode or place name
// found by this deployment's /api/public/place (server/places.ts, postcodes.io: free, no key).
import { useEffect, useState } from "react";
import { CITIES } from "../map/ukmap";

export interface Place { name: string; lat: number; lon: number; /** Found by search, not one of the map's towns. */ found?: boolean }

/** One of the map's towns, by name (any case). */
export function townNamed(text: string): Place | null {
  const t = text.trim().toLowerCase();
  const c = CITIES.find((x) => x.name.toLowerCase() === t);
  return c ? { name: c.name, lat: c.lat, lon: c.lon } : null;
}

const known = new Map<string, Promise<{ place: Place | null; note: string | null }>>();

/** Looks a place up on the deployment (`origin`): null with a note when it isn't found or the
 *  search isn't available (the static preview). */
export function lookupPlace(origin: string | undefined, text: string): Promise<{ place: Place | null; note: string | null }> {
  const q = text.trim().replace(/\s+/g, " ");
  const town = townNamed(q);
  if (town) return Promise.resolve({ place: town, note: null });
  if (q.length < 2) return Promise.resolve({ place: null, note: null });
  if (!origin) return Promise.resolve({ place: null, note: "Place search isn't available here: choose a town from the list" });
  const key = `${origin}|${q.toLowerCase()}`;
  let p = known.get(key);
  if (!p) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10_000);
    p = fetch(`${origin.replace(/\/+$/, "")}/api/public/place?q=${encodeURIComponent(q)}`, { headers: { Accept: "application/json" }, signal: ctl.signal })
      .then(async (r) => {
        const j = (await r.json().catch(() => null)) as { data?: { name: string; lat: number; lon: number }; error?: { message?: string } } | null;
        return r.ok && j?.data && Number.isFinite(j.data.lat) ? { place: { name: j.data.name, lat: j.data.lat, lon: j.data.lon, found: true }, note: null } : { place: null, note: j?.error?.message ?? "We couldn't find that place" };
      })
      .catch(() => ({ place: null, note: "Place search didn't answer: try again, or choose a town" }))
      .finally(() => clearTimeout(timer));
    known.set(key, p);
    void p.then((x) => { if (!x.place) known.delete(key); });
  }
  return p;
}

/** The place for what's typed in a From or To box, looked up after a short pause in typing. */
export function usePlace(origin: string | undefined, text: string): { place: Place | null; note: string | null; loading: boolean } {
  const q = text.trim();
  const town = townNamed(q);
  const [state, setState] = useState<{ q: string; place: Place | null; note: string | null } | null>(null);
  useEffect(() => {
    if (town || q.length < 2) return;
    let live = true;
    const t = setTimeout(() => { void lookupPlace(origin, q).then((r) => { if (live) setState({ q, ...r }); }); }, 500);
    return () => { live = false; clearTimeout(t); };
  }, [origin, q, town]);
  if (town) return { place: town, note: null, loading: false };
  if (q.length < 2) return { place: null, note: null, loading: false };
  const current = state?.q === q;
  return { place: current ? state!.place : null, note: current ? state!.note : null, loading: !current };
}
