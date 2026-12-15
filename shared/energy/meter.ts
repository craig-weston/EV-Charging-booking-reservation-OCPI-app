// What the chargers measured: their energy meters, power and the truck's own charge level.
//
// Stations send meter readings in OCPP MeterValues (1.6, 2.0.1, 2.1) and inside TransactionEvent
// (2.0.1, 2.1). We read four measurands:
//   Energy.Active.Import.Register   energy into the truck, a running total (kWh)
//   Energy.Active.Export.Register   energy given back (V2G), a running total (kWh)
//   Power.Active.Import / Export    power now (kW)
//   SoC                             the truck's battery level, from the truck over ISO 15118 (%)
//
// The latest reading per charger is kept, plus the last reading in each half-hour, so we can work
// out what was really used over any window (a grid event, a night of V2G) from two register values.
// See docs/chargers.md#meter-readings.

import { iso } from "../util";
import { HALF_HOUR } from "./carbon";

export interface MeterReading {
  /** Register: total energy into the truck, kWh. */
  import_kwh?: number;
  /** Register: total energy given back, kWh. */
  export_kwh?: number;
  /** Power now, kW: positive charging, negative giving back. */
  power_kw?: number;
  /** The truck's battery level, %, as the truck told the charger. */
  soc_pct?: number;
  /** When the charger measured it. */
  at: string;
}

/** A reading for one EVSE (`evse` null or 0: the whole station). */
export interface MeterReport extends MeterReading { evse: number | null }

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : typeof v === "string" && /^\d{1,4}$/.test(v) ? Number(v) : null);
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const when = (v: unknown, now: Date) => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  // A station's clock can be off: never accept a time from the future.
  return iso(Number.isNaN(t) ? now.getTime() : Math.min(t, now.getTime() + 60_000));
};

/** A sampled value's unit as a factor to kWh / kW (1.6: `unit`; 2.x: `unitOfMeasure.unit` with a power-of-ten multiplier). */
function factor(s: Record<string, unknown>, energy: boolean): number | null {
  const u = obj(s.unitOfMeasure);
  const unit = String(u.unit ?? s.unit ?? (energy ? "Wh" : "W"));
  const mult = num(u.multiplier) ?? 0;
  const scale = Math.pow(10, Math.max(-6, Math.min(6, mult)));
  switch (unit) {
    case "Wh": case "W": return scale / 1000;
    case "kWh": case "kW": return scale;
    default: return null;
  }
}

/** One meterValue entry ({ timestamp, sampledValue[] }) → a reading. Per-phase values are skipped
 *  (we want the totals), as are readings taken at the start of a transaction for power. */
function reading(mv: Record<string, unknown>, now: Date): MeterReading | null {
  const out: MeterReading = { at: when(mv.timestamp, now) };
  let any = false;
  for (const raw of arr(mv.sampledValue, 60)) {
    const s = obj(raw);
    if (s.phase != null && s.phase !== "") continue;
    const measurand = String(s.measurand ?? "Energy.Active.Import.Register");
    const v = num(s.value);
    if (v == null) continue;
    if (measurand === "SoC") {
      if (v >= 0 && v <= 100) { out.soc_pct = Math.round(v * 10) / 10; any = true; }
      continue;
    }
    const isEnergy = measurand.startsWith("Energy.");
    const f = factor(s, isEnergy);
    if (f == null) continue;
    const x = Math.round(v * f * 1000) / 1000;
    if (measurand === "Energy.Active.Import.Register" && x >= 0) { out.import_kwh = x; any = true; }
    else if (measurand === "Energy.Active.Export.Register" && x >= 0) { out.export_kwh = x; any = true; }
    else if (measurand === "Power.Active.Import" && x >= 0) { out.power_kw = Math.round(((out.power_kw ?? 0) + x) * 10) / 10; any = true; }
    else if (measurand === "Power.Active.Export" && x >= 0) { out.power_kw = Math.round(((out.power_kw ?? 0) - x) * 10) / 10; any = true; }
  }
  return any ? out : null;
}

/** MeterValues and TransactionEvent → readings. Anything else → none. */
export function meterReports(action: string, p: Record<string, unknown>, now: Date): MeterReport[] {
  let evse: number | null;
  let values: unknown[];
  if (action === "MeterValues") {
    evse = int(p.evseId) ?? int(p.connectorId);
    values = arr(p.meterValue, 20);
  } else if (action === "TransactionEvent") {
    evse = int(obj(p.evse).id);
    values = arr(p.meterValue, 20);
  } else return [];
  const out: MeterReport[] = [];
  for (const mv of values) {
    const r = reading(obj(mv), now);
    if (r) out.push({ evse, ...r });
  }
  return out;
}

/** Readings that arrive split (energy in one, SoC in another) become one: the newest values win. */
export function mergeReading(cur: MeterReading | null, next: MeterReading): MeterReading {
  if (!cur) return next;
  const [older, newer] = cur.at <= next.at ? [cur, next] : [next, cur];
  return { ...older, ...Object.fromEntries(Object.entries(newer).filter(([, v]) => v !== undefined)), at: newer.at } as MeterReading;
}

/** The half-hour a reading belongs to, as an ISO time: the key for the half-hourly log. */
export const slotOf = (at: string) => iso(Math.floor(Date.parse(at) / HALF_HOUR) * HALF_HOUR);

/** How old a reading can be and still count as "now". */
export const METER_FRESH_MS = 20 * 60_000;
/** A register reading counts as the value at a moment if it was taken within this long before it. */
const EDGE_MS = 40 * 60_000;

/** The last reading at or before `t` with a register, if it's recent enough to stand for `t`. */
function registerAt(log: MeterReading[], t: number, key: "import_kwh" | "export_kwh"): MeterReading | null {
  let best: MeterReading | null = null;
  for (const r of log) {
    const at = Date.parse(r.at);
    if (r[key] == null || at > t) continue;
    if (!best || at > Date.parse(best.at)) best = r;
  }
  return best && t - Date.parse(best.at) <= EDGE_MS ? best : null;
}

/** Energy one charger measured between two moments, from its half-hourly log: register at the end
 *  minus register at the start. Null when the log doesn't cover both ends, or the meter was reset. */
export function measuredBetween(log: MeterReading[], from: number, to: number): { import_kwh: number; export_kwh: number } | null {
  const a = registerAt(log, from, "import_kwh"), b = registerAt(log, to, "import_kwh");
  if (!a || !b || b.import_kwh! < a.import_kwh!) return null;
  const ea = registerAt(log, from, "export_kwh"), eb = registerAt(log, to, "export_kwh");
  const exp = ea && eb && eb.export_kwh! >= ea.export_kwh! ? eb.export_kwh! - ea.export_kwh! : 0;
  return { import_kwh: Math.round((b.import_kwh! - a.import_kwh!) * 10) / 10, export_kwh: Math.round(exp * 10) / 10 };
}

/** Energy a charger measured from `from` (or its first reading after it) to its latest reading. */
export function measuredSince(log: MeterReading[], from: number): { import_kwh: number; export_kwh: number; since: string; to: string } | null {
  const list = log.filter((r) => r.import_kwh != null && Date.parse(r.at) >= from - EDGE_MS).sort((a, b) => a.at.localeCompare(b.at));
  if (list.length < 2) return null;
  const a = list[0], b = list[list.length - 1];
  if (b.import_kwh! < a.import_kwh!) return null;
  const exp = a.export_kwh != null && b.export_kwh != null && b.export_kwh >= a.export_kwh ? b.export_kwh - a.export_kwh : 0;
  return { import_kwh: Math.round((b.import_kwh! - a.import_kwh!) * 10) / 10, export_kwh: Math.round(exp * 10) / 10, since: a.at, to: b.at };
}

export type MeasuredByCharger = Record<string, NonNullable<ReturnType<typeof measuredSince>>>;
/** What each charger measured since `from` (the Depot page shows the last 24 hours). */
export function measuredByCharger(logs: Record<string, MeterReading[]>, from: number): MeasuredByCharger {
  const out: MeasuredByCharger = {};
  for (const [id, log] of Object.entries(logs)) { const m = measuredSince(log, from); if (m) out[id] = m; }
  return out;
}

/** Energy per half-hour from the log: the difference between consecutive half-hours' registers.
 *  Half-hours without a reading on both sides are left out. */
export function halfHourly(log: MeterReading[]): { start: string; import_kwh: number; export_kwh: number }[] {
  const sorted = [...log].filter((r) => r.import_kwh != null).sort((x, y) => x.at.localeCompare(y.at));
  const out: { start: string; import_kwh: number; export_kwh: number }[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    if (Date.parse(b.at) - Date.parse(a.at) > HALF_HOUR + EDGE_MS || b.import_kwh! < a.import_kwh!) continue;
    const exp = a.export_kwh != null && b.export_kwh != null && b.export_kwh >= a.export_kwh ? b.export_kwh - a.export_kwh : 0;
    out.push({ start: slotOf(b.at), import_kwh: Math.round((b.import_kwh! - a.import_kwh!) * 10) / 10, export_kwh: Math.round(exp * 10) / 10 });
  }
  return out;
}

/** What a depot's chargers measured over a window, all chargers together. `complete` is false when
 *  any of `chargers` has no readings covering the window, so the figure can't be trusted as the
 *  depot's total. */
export function depotMeasured(logs: Record<string, MeterReading[]>, chargers: string[], from: number, to: number): { import_kwh: number; export_kwh: number; complete: boolean; chargers: number } {
  let imp = 0, exp = 0, n = 0, complete = chargers.length > 0;
  for (const id of chargers) {
    const m = measuredBetween(logs[id] ?? [], from, to);
    if (!m) { complete = false; continue; }
    imp += m.import_kwh; exp += m.export_kwh; n++;
  }
  return { import_kwh: Math.round(imp * 10) / 10, export_kwh: Math.round(exp * 10) / 10, complete, chargers: n };
}

/** MeterValues frames a charger sends (the simulator uses these, so the demo goes through the same
 *  parser as a real station). Energy in Wh, as most stations send it. */
export function meterFrame(evseId: number, r: MeterReading, id: string): unknown {
  const sv: Record<string, unknown>[] = [];
  if (r.import_kwh != null) sv.push({ value: Math.round(r.import_kwh * 1000), measurand: "Energy.Active.Import.Register", unitOfMeasure: { unit: "Wh" } });
  if (r.export_kwh != null) sv.push({ value: Math.round(r.export_kwh * 1000), measurand: "Energy.Active.Export.Register", unitOfMeasure: { unit: "Wh" } });
  if (r.power_kw != null) sv.push(r.power_kw >= 0
    ? { value: Math.round(r.power_kw * 1000), measurand: "Power.Active.Import", unitOfMeasure: { unit: "W" } }
    : { value: Math.round(-r.power_kw * 1000), measurand: "Power.Active.Export", unitOfMeasure: { unit: "W" } });
  if (r.soc_pct != null) sv.push({ value: r.soc_pct, measurand: "SoC", unitOfMeasure: { unit: "Percent" } });
  return [2, id, "MeterValues", { evseId, meterValue: [{ timestamp: r.at, sampledValue: sv }] }];
}
