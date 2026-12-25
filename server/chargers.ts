// The chargers' side of depot charging: their answers to the plans we send, and their state.
//
// - CitrineOS: each SetChargingProfile call carries a callbackUrl, so CitrineOS posts the charger's
//   answer back to us. We also subscribe (CitrineOS webhooks) to each station's StatusNotification
//   and NotifyEvent messages, so a fault shows up here within seconds.
// - A depot operator's own system can post to the same addresses (docs/chargers.md).
// - The simulator answers like a real charger, and can develop a fault a few seconds after a plan
//   is sent, reported through the same OCPP messages a real station sends.
//
//   POST /api/chargers/{fleet}/{depot}/{token}                    station events (CitrineOS's format)
//   POST /api/chargers/{fleet}/{depot}/{token}?charger=…&sent=…   a charger's answer to a plan
//
// Facts are stored one per key (server/livekeys.ts), so answers arriving together never overwrite
// each other.
import type { Ctx } from "./context";
import type { Depot } from "../shared/energy/depot";
import type { ChargerDispatchResult } from "../shared/model";
import {
  checkProfile, chargerNow, faultFrames, parseFrame, profileAnswer, stationReports,
  type ChargerAnswer, type ChargerNow, type ChargerProblem, type ChargerStatus, type StationLink,
} from "../shared/energy/chargers";
import { chargerKey, chargersPrefix, getLive, hookKey, meterLogKey, meterLogsPrefix, seg, simKey, simMeterKey, stationKey, stationsPrefix, subscribedPrefix, unseg } from "./livekeys";
import { meterFrame, meterReports, mergeReading, slotOf, type MeterReading } from "../shared/energy/meter";
import { openSecret, safeEqual, sealSecret } from "./security";
import { iso } from "../shared/util";
import { HALF_HOUR } from "../shared/energy/carbon";

/** How long after a plan is sent the simulated fault appears. */
export const SIM_FAULT_AFTER_MS = 6_000;
export const SIM_FAULT_TEXT = "Earth leakage (the residual current device tripped)";
const TIMEOUT_MS = 8_000;

interface SimFault { charger_id: string; at: string; sent_at: string; applied?: boolean }

/** The simulator's meters: each charger follows the power steps it was sent, and its registers count
 *  up. `truck`: the battery on it, so the charger can report the truck's charge like ISO 15118 does. */
interface SimMeters {
  start: number;
  last: number;
  chargers: Record<string, { evse: number; station: string; steps: { s: number; kw: number }[]; truck?: { soc: number; battery: number } }>;
  registers: Record<string, { imp: number; exp: number }>;
}
/** The simulated meters advance in 5-minute steps and report once a half-hour (and now). */
const SIM_STEP_MS = 5 * 60_000;

/** The secret part of the depot's report address: random, sealed, made the first time it's needed. */
export async function hookToken(ctx: Ctx, fleetId: string, depotId: string, create = true): Promise<string | null> {
  const open = async () => {
    const sealed = await getLive<string>(ctx.store, hookKey(fleetId, depotId));
    return sealed ? openSecret(sealed, ctx.env.DATA_ENCRYPTION_KEY, ctx.env.DATA_ENCRYPTION_KEY_PREVIOUS) : null;
  };
  const existing = await open();
  if (existing || !create) return existing;
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  await ctx.store.putLive({ [hookKey(fleetId, depotId)]: await sealSecret(token, ctx.env.DATA_ENCRYPTION_KEY) });
  // Two sends at once: both use whichever token was stored last.
  return (await open()) ?? token;
}

/** Where stations' messages for this depot are sent. */
export const reportUrl = (ctx: Ctx, fleetId: string, depotId: string, token: string) =>
  `${ctx.baseUrl.replace(/\/+$/, "")}/api/chargers/${encodeURIComponent(fleetId)}/${encodeURIComponent(depotId)}/${token}`;
/** Where one charger's answer to the plan sent at `sentAt` goes. */
export const answerUrl = (report: string, chargerId: string, sentAt: string) => `${report}?charger=${encodeURIComponent(chargerId)}&sent=${encodeURIComponent(sentAt)}`;

/** Every charger at the depot now: state, fault, and its answer to the latest plan. */
export async function depotChargers(ctx: Ctx, fleetId: string, depot: Depot): Promise<Record<string, ChargerNow>> {
  if (depot.control.kind === "simulated") return {};
  const [facts, links] = await Promise.all([
    ctx.store.listLive<unknown>(chargersPrefix(fleetId, depot.id)),
    ctx.store.listLive<StationLink>(stationsPrefix(fleetId, depot.id)),
  ]);
  const by: Record<string, { status?: ChargerStatus; problem?: ChargerProblem; answer?: ChargerAnswer; meter?: MeterReading }> = {};
  for (const [k, v] of Object.entries(facts)) {
    const [c, fact] = k.split("/");
    if ((fact === "status" || fact === "problem" || fact === "answer" || fact === "meter")) (by[unseg(c)] ??= {})[fact] = v as never;
  }
  return Object.fromEntries(depot.chargers.map((ch) => [ch.id, chargerNow(by[ch.id] ?? {}, links[seg(ch.station_id)])]));
}

/** Stores each fact unless a newer one is already there. */
async function putNewer(ctx: Ctx, facts: Record<string, { at: string }>): Promise<number> {
  const keep: Record<string, { at: string }> = {};
  for (const [key, value] of Object.entries(facts)) {
    const cur = await getLive<{ at: string }>(ctx.store, key);
    if (!cur || cur.at <= value.at) keep[key] = value;
  }
  if (Object.keys(keep).length) await ctx.store.putLive(keep);
  return Object.keys(keep).length;
}

/** What a station said (an OCPP-J call from it), for the depot's chargers on that station. Returns
 *  how many facts were stored. */
export async function recordStationMessage(ctx: Ctx, fleetId: string, depot: Depot, stationId: string, raw: unknown): Promise<number> {
  const frame = parseFrame(raw);
  if (!frame || frame.type !== 2 || !frame.action) return 0;
  const facts: Record<string, { at: string }> = {};
  for (const r of stationReports(frame.action, frame.payload, ctx.now())) {
    const targets = depot.chargers.filter((c) => c.station_id === stationId && (r.evse == null || r.evse === 0 || c.evse_id === r.evse));
    for (const c of targets) {
      if (r.status) { const f: ChargerStatus = { state: r.status, at: r.at }; facts[chargerKey(fleetId, depot.id, c.id, "status")] = f; }
      if (r.problem) { const f: ChargerProblem = { ...r.problem, at: r.at }; facts[chargerKey(fleetId, depot.id, c.id, "problem")] = f; }
    }
  }
  const stored = await putNewer(ctx, facts);
  return stored + await recordMeter(ctx, fleetId, depot, stationId, meterReports(frame.action, frame.payload, ctx.now()));
}

/** Meter readings: merged into the charger's latest reading and into its half-hour in the log. */
async function recordMeter(ctx: Ctx, fleetId: string, depot: Depot, stationId: string, reports: ReturnType<typeof meterReports>): Promise<number> {
  if (!reports.length) return 0;
  const put: Record<string, MeterReading> = {};
  const cached = async (key: string) => put[key] ?? (await getLive<MeterReading>(ctx.store, key));
  for (const { evse, ...r } of reports.sort((a, b) => a.at.localeCompare(b.at))) {
    // A whole-station reading only means something for a single-charger station.
    const onStation = depot.chargers.filter((c) => c.station_id === stationId);
    const targets = evse == null || evse === 0 ? (onStation.length === 1 ? onStation : []) : onStation.filter((c) => c.evse_id === evse);
    for (const c of targets) {
      const latest = chargerKey(fleetId, depot.id, c.id, "meter");
      put[latest] = mergeReading(await cached(latest), r);
      const slot = meterLogKey(fleetId, depot.id, c.id, slotOf(r.at));
      put[slot] = mergeReading(await cached(slot), r);
    }
  }
  if (Object.keys(put).length) await ctx.store.putLive(put);
  return Object.keys(put).length;
}

/** Each charger's half-hourly meter log, oldest first. */
export async function depotMeterLogs(ctx: Ctx, fleetId: string, depot: Depot): Promise<Record<string, MeterReading[]>> {
  const all = await ctx.store.listLive<MeterReading>(meterLogsPrefix(fleetId, depot.id));
  const out: Record<string, MeterReading[]> = {};
  for (const [k, v] of Object.entries(all)) {
    const [c, slot] = k.split("/");
    if (slot) (out[unseg(c)] ??= []).push(v);
  }
  for (const list of Object.values(out)) list.sort((a, b) => a.at.localeCompare(b.at));
  return out;
}

/** Drops half-hours older than `keepMs` from every charger's log (the logs only serve the last two weeks). */
export async function pruneMeterLogs(ctx: Ctx, fleetId: string, depot: Depot, keepMs = 15 * 864e5): Promise<number> {
  const cutoff = ctx.now().getTime() - keepMs;
  const all = await ctx.store.listLive<MeterReading>(meterLogsPrefix(fleetId, depot.id));
  let n = 0;
  for (const [k, v] of Object.entries(all)) {
    if (Date.parse(v.at) >= cutoff) continue;
    await ctx.store.deleteLive(meterLogsPrefix(fleetId, depot.id) + k);
    n++;
  }
  return n;
}

/** A charger's answer to the plan sent at `sentAt`. An answer to an older plan never replaces a newer one. */
export async function recordAnswer(ctx: Ctx, fleetId: string, depot: Depot, chargerId: string, sentAt: string, payload: Record<string, unknown>): Promise<boolean> {
  const a = profileAnswer(payload);
  const sent = Date.parse(sentAt);
  if (!a || Number.isNaN(sent) || !depot.chargers.some((c) => c.id === chargerId)) return false;
  const key = chargerKey(fleetId, depot.id, chargerId, "answer");
  const cur = await getLive<ChargerAnswer>(ctx.store, key);
  const sent_at = iso(sent);
  if (cur && cur.sent_at > sent_at) return true;
  await ctx.store.putLive({ [key]: { ...a, at: iso(ctx.now()), sent_at } satisfies ChargerAnswer });
  return true;
}

/** Inbound: CitrineOS (subscriptions and callbacks), or a depot operator's own system. */
export async function handleChargerHook(ctx: Ctx, fleetId: string, depotId: string, token: string, url: URL, text: string): Promise<{ status: number; data: unknown }> {
  const notFound = { status: 404, data: { error: { message: "Not found" } } };
  const bad = (message: string) => ({ status: 400, data: { error: { message } } });
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return notFound;
  const row = await ctx.store.getEnergy(fleetId).catch(() => null);
  const depot = row?.config.depots.find((d) => d.id === depotId);
  if (!depot) return notFound;
  const expected = await hookToken(ctx, fleetId, depotId, false);
  if (!expected || !safeEqual(token, expected)) return notFound;
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text || "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return bad("Send a JSON object");
    body = parsed as Record<string, unknown>;
  } catch { return bad("Send JSON"); }

  const charger = url.searchParams.get("charger");
  if (charger !== null) {
    return (await recordAnswer(ctx, fleetId, depot, charger, url.searchParams.get("sent") ?? "", body))
      ? { status: 200, data: { ok: true } }
      : bad("Send the charger's answer: { \"status\": \"Accepted\" } or { \"status\": \"Rejected\" }, for one of this depot's chargers");
  }
  const station = String(body.ocppConnectionName ?? body.stationId ?? body.station_id ?? "").slice(0, 120);
  if (!station) return bad("Name the station: ocppConnectionName (or stationId)");
  const event = String(body.event ?? "message");
  if (event === "connected" || event === "closed") {
    if (!depot.chargers.some((c) => c.station_id === station)) return { status: 200, data: { ok: true, recorded: 0 } };
    await ctx.store.putLive({ [stationKey(fleetId, depot.id, station)]: { online: event === "connected", at: iso(ctx.now()) } satisfies StationLink });
    return { status: 200, data: { ok: true, recorded: 1 } };
  }
  // Only what the station said; our own commands to it (origin "csms") are ignored.
  if (event !== "message" || (body.origin != null && body.origin !== "cs")) return { status: 200, data: { ok: true, recorded: 0 } };
  return { status: 200, data: { ok: true, recorded: await recordStationMessage(ctx, fleetId, depot, station, body.message) } };
}

// Redirects are never followed: the token and the signed plan go only to the address in the settings.
async function call(ctx: Ctx, req: Request): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try { return await ctx.transport(new Request(req, { signal: ctl.signal, redirect: "manual" })); } finally { clearTimeout(timer); }
}

/** Asks CitrineOS to send us each station's status messages, once per station. Best effort: a
 *  station that fails is tried again with the next plan. */
export async function subscribeStations(ctx: Ctx, fleetId: string, depot: Depot, report: string, auth: Record<string, string>): Promise<number> {
  const c = depot.control;
  if (c.kind !== "citrineos") return 0;
  const done = await ctx.store.listLive<{ base_url: string }>(subscribedPrefix(fleetId, depot.id));
  let n = 0;
  for (const station of [...new Set(depot.chargers.map((ch) => ch.station_id))]) {
    if (done[seg(station)]?.base_url === c.base_url) continue;
    const common = { onConnect: true, onClose: true, onMessage: true, sentMessage: false, messageRegexFilter: "StatusNotification|NotifyEvent|MeterValues|TransactionEvent", url: report };
    const post = (path: string, body: object) => call(ctx, new Request(`${c.base_url}${path}?tenantId=${encodeURIComponent(c.tenant_id)}`, {
      method: "POST", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify(body),
    }));
    try {
      let res = await post("/ocpprouter/subscription", { ocppConnectionName: station, ...common });
      // CitrineOS 1.x
      if (res.status === 404) res = await post("/data/ocpprouter/subscription", { stationId: station, ...common });
      if (res.ok) { await ctx.store.putLive({ [subscribedPrefix(fleetId, depot.id) + seg(station)]: { base_url: c.base_url, at: iso(ctx.now()) } }); n++; }
    } catch { /* tried again next time */ }
  }
  return n;
}

const steps = (request: Record<string, unknown>) => {
  const s = (request.chargingProfile as { chargingSchedule?: { chargingSchedulePeriod?: unknown[] }[] } | undefined)?.chargingSchedule?.[0]?.chargingSchedulePeriod;
  return Array.isArray(s) ? s.length : 0;
};

/** The simulator: each charger checks its profile like a real one and answers straight away. The
 *  charger set to develop a fault reports one a few seconds later. */
/** `pluggedIn`: chargers with a truck on them now (the others are free, plan or not). */
/** `trucks`: the battery on each charger with a truck plugged in, for the simulated meters. */
export async function simulatorSend(ctx: Ctx, fleetId: string, depot: Depot, profiles: { charger: Depot["chargers"][number]; request: Record<string, unknown> }[], sentAt: string, pluggedIn: Set<string> = new Set(), trucks: Record<string, { soc: number; battery: number }> = {}): Promise<ChargerDispatchResult[]> {
  await simulatorTick(ctx, fleetId, depot); // bring the meters up to now under the old plan first
  const now = await depotChargers(ctx, fleetId, depot);
  const results: ChargerDispatchResult[] = profiles.map(({ charger, request }) => {
    const check = checkProfile(request, charger.max_kw * 1000);
    return check.status === "Accepted"
      ? { charger_id: charger.id, ok: true, status: null, message: `Accepted: ${steps(request)} power ${steps(request) === 1 ? "step" : "steps"}`, answer: "accepted", answered_at: sentAt }
      : { charger_id: charger.id, ok: false, status: null, message: `Refused: ${check.reason}`, answer: "rejected", answered_at: sentAt };
  });
  // Chargers report their state when they get a plan (a truck plugged in, or free), unless faulted.
  // A plan for a truck that's still on the road leaves its charger free until it arrives.
  const facts: Record<string, ChargerStatus> = {};
  for (const ch of depot.chargers) {
    if (now[ch.id]?.state === "faulted" || now[ch.id]?.state === "unavailable") continue;
    facts[chargerKey(fleetId, depot.id, ch.id, "status")] = { state: pluggedIn.has(ch.id) ? "occupied" : "available", at: sentAt };
  }
  if (Object.keys(facts).length) await ctx.store.putLive(facts);
  const prev = await getLive<SimMeters>(ctx.store, simMeterKey(fleetId, depot.id));
  const sent = Date.parse(sentAt);
  const meters: SimMeters = { start: sent, last: sent, chargers: {}, registers: prev?.registers ?? {} };
  for (const { charger, request } of profiles) {
    if (results.find((r) => r.charger_id === charger.id)?.answer !== "accepted") continue;
    const sched = ((request.chargingProfile as { chargingSchedule?: Record<string, unknown>[] } | undefined)?.chargingSchedule ?? [])[0] ?? {};
    const t0 = Date.parse(String(sched.startSchedule ?? sentAt));
    const steps = (Array.isArray(sched.chargingSchedulePeriod) ? sched.chargingSchedulePeriod : []).map((p: { startPeriod: number; limit: number; setpoint?: number }) => ({ s: t0 + p.startPeriod * 1000, kw: (typeof p.setpoint === "number" ? p.setpoint : p.limit) / 1000 }));
    meters.chargers[charger.id] = { evse: charger.evse_id, station: charger.station_id, steps, ...(trucks[charger.id] ? { truck: trucks[charger.id] } : {}) };
  }
  // Chargers with nothing planned still report their (still) meters, as real ones do on a clock.
  for (const ch of depot.chargers) meters.chargers[ch.id] ??= { evse: ch.evse_id, station: ch.station_id, steps: [] };
  await ctx.store.putLive({ [simMeterKey(fleetId, depot.id)]: meters });
  const f = depot.control.kind === "simulator" ? depot.control.fault_charger_id : undefined;
  if (f && profiles.some((p) => p.charger.id === f) && now[f]?.state !== "faulted") {
    await ctx.store.putLive({ [simKey(fleetId, depot.id)]: { charger_id: f, at: iso(Date.parse(sentAt) + SIM_FAULT_AFTER_MS), sent_at: sentAt } satisfies SimFault });
  }
  return results;
}

/** Lets the simulator's fault happen once its time has come (called when the plan is read). */
export async function simulatorTick(ctx: Ctx, fleetId: string, depot: Depot): Promise<boolean> {
  if (depot.control.kind !== "simulator") return false;
  await simulatorMeters(ctx, fleetId, depot);
  const sim = await getLive<SimFault>(ctx.store, simKey(fleetId, depot.id));
  if (!sim || sim.applied || Date.parse(sim.at) > ctx.now().getTime()) return false;
  await ctx.store.putLive({ [simKey(fleetId, depot.id)]: { ...sim, applied: true } });
  const ch = depot.chargers.find((c) => c.id === sim.charger_id);
  if (!ch) return false;
  for (const frame of faultFrames(ch.evse_id, sim.at, SIM_FAULT_TEXT)) await recordStationMessage(ctx, fleetId, depot, ch.station_id, frame);
  return true;
}

/** Moves the simulated meters on to now: each charger draws (or gives back) the power it was told
 *  to, and reports its registers once a half-hour and at the end, as MeterValues frames. */
export async function simulatorMeters(ctx: Ctx, fleetId: string, depot: Depot): Promise<number> {
  const key = simMeterKey(fleetId, depot.id);
  const m = await getLive<SimMeters>(ctx.store, key);
  const now = ctx.now().getTime();
  if (!m || now - m.last < 60_000) return 0;
  // Catch up at most a week; anything older is skipped (registers don't move while nobody looks).
  let t = Math.max(m.last, now - 7 * 864e5);
  let frames = 0;
  while (t < now) {
    const next = Math.min(now, t + SIM_STEP_MS);
    const report = Math.floor(next / HALF_HOUR) !== Math.floor(t / HALF_HOUR) || next === now;
    for (const [id, c] of Object.entries(m.chargers)) {
      const step = [...c.steps].reverse().find((p) => p.s <= t);
      const kw = step?.kw ?? 0;
      const reg = (m.registers[id] ??= { imp: 0, exp: 0 });
      const kwh = (kw * (next - t)) / 3_600_000;
      if (kwh > 0) reg.imp += kwh; else reg.exp -= kwh;
      if (c.truck && c.truck.battery > 0) c.truck.soc = Math.max(0, Math.min(100, c.truck.soc + ((kwh > 0 ? kwh * 0.93 : kwh / 0.93) / c.truck.battery) * 100));
      if (!report) continue;
      const r: MeterReading = { import_kwh: Math.round(reg.imp * 1000) / 1000, export_kwh: Math.round(reg.exp * 1000) / 1000, power_kw: Math.round(kw * 10) / 10, at: iso(next), ...(c.truck ? { soc_pct: Math.round(c.truck.soc * 10) / 10 } : {}) };
      frames += await recordStationMessage(ctx, fleetId, depot, c.station, meterFrame(c.evse, r, `sim-m-${next}-${c.evse}`)) > 0 ? 1 : 0;
    }
    t = next;
  }
  await ctx.store.putLive({ [key]: { ...m, last: now } satisfies SimMeters });
  return frames;
}

/** Forgets what the depot's chargers reported (the simulator's "clear the fault"). */
export async function resetChargers(ctx: Ctx, fleetId: string, depot: Depot): Promise<void> {
  await Promise.all([
    ctx.store.deleteLive(chargersPrefix(fleetId, depot.id)),
    ctx.store.deleteLive(stationsPrefix(fleetId, depot.id)),
    ctx.store.deleteLive(simKey(fleetId, depot.id)),
    ctx.store.deleteLive(meterLogsPrefix(fleetId, depot.id)),
    ctx.store.deleteLive(simMeterKey(fleetId, depot.id)),
  ]);
}
