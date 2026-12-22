// Switch planner: what it would cost a UK fleet to move a group of diesel HGVs to electric, how much
// depot power they'd need, and whether the work fits the range and payload. Pure functions, no I/O.
//
// Everything is an estimate from the inputs. Money is GBP ex VAT, distance is miles. Driver wages are
// left out of both sides, except for the extra trips an electric truck needs when it can't carry as
// much. Sources for each default are in SOURCES below and docs/switch-planner.md.

export type TruckClass = "artic44" | "artic40" | "rigid26" | "rigid18";

export interface ClassFigures {
  label: string;
  short: string;
  electric_price: number;
  diesel_price: number;
  /** Zero Emission Truck Grant: 40% of the price, up to this much. */
  grant_cap: number;
  kwh_per_mile: number;
  mpg: number;
  /** Battery size, kWh. */
  battery_kwh: number;
  diesel_payload_kg: number;
  electric_payload_kg: number;
  /** Vehicle tax and HGV levy a year for a Euro VI diesel. Zero-emission trucks pay neither. */
  road_tax: number;
}

export const CLASSES: Record<TruckClass, ClassFigures> = {
  artic44: { label: "44-tonne artic (6x2)", short: "44 t artic", electric_price: 221_000, diesel_price: 100_000, grant_cap: 81_000, kwh_per_mile: 1.93, mpg: 8.3, battery_kwh: 600, diesel_payload_kg: 28_355, electric_payload_kg: 25_010, road_tax: 620 },
  artic40: { label: "40-tonne artic (4x2)", short: "40 t artic", electric_price: 221_000, diesel_price: 100_000, grant_cap: 81_000, kwh_per_mile: 1.93, mpg: 8.3, battery_kwh: 600, diesel_payload_kg: 25_645, electric_payload_kg: 24_610, road_tax: 620 },
  rigid26: { label: "26-tonne rigid", short: "26 t rigid", electric_price: 200_000, diesel_price: 100_000, grant_cap: 52_000, kwh_per_mile: 1.53, mpg: 10.9, battery_kwh: 400, diesel_payload_kg: 15_000, electric_payload_kg: 14_500, road_tax: 162 },
  rigid18: { label: "18-tonne rigid", short: "18 t rigid", electric_price: 160_000, diesel_price: 80_000, grant_cap: 37_000, kwh_per_mile: 1.53, mpg: 10.9, battery_kwh: 300, diesel_payload_kg: 10_000, electric_payload_kg: 9_500, road_tax: 162 },
};
export const CLASS_IDS = Object.keys(CLASSES) as TruckClass[];

export interface PlanInputs {
  truck: TruckClass;
  trucks: number;
  /** Compare with the diesel the fleet already has: its price is then what that truck is worth today. */
  old_truck: boolean;
  miles_per_day: number;
  days_per_year: number;
  years: number;
  // vehicle
  electric_price: number;
  diesel_price: number;
  truck_grant: boolean;
  electric_resale_pct: number;
  diesel_resale_pct: number;
  finance_pct: number;
  // running
  kwh_per_mile: number;
  mpg: number;
  diesel_ppl: number;
  depot_ppkwh: number;
  public_ppkwh: number;
  /** Share of charging done at public sites, %. null works it out from the battery. */
  public_pct: number | null;
  diesel_maint_ppm: number;
  electric_maint_ppm: number;
  road_tax: number;
  // charging kit
  charger_cost: number;
  grid_cost: number;
  depot_grant: boolean;
  charger_life: number;
  // load and range
  battery_kwh: number;
  winter_pct: number;
  weight_limited: boolean;
  diesel_payload_kg: number;
  electric_payload_kg: number;
  driver_ppm: number;
  // depot power
  arrive: number;
  leave: number;
  charger_kw: number;
  spare_kw: number;
  lease_years: number;
}

const classDefaults = (c: TruckClass) => {
  const f = CLASSES[c];
  return { electric_price: f.electric_price, diesel_price: f.diesel_price, kwh_per_mile: f.kwh_per_mile, mpg: f.mpg, battery_kwh: f.battery_kwh, diesel_payload_kg: f.diesel_payload_kg, electric_payload_kg: f.electric_payload_kg, road_tax: f.road_tax };
};

export function defaultsFor(truck: TruckClass): PlanInputs {
  return {
    truck, trucks: 5, old_truck: false, miles_per_day: 200, days_per_year: 250, years: 5,
    ...classDefaults(truck),
    truck_grant: true, electric_resale_pct: 25, diesel_resale_pct: 35, finance_pct: 7,
    diesel_ppl: 152.5, depot_ppkwh: 24.5, public_ppkwh: 39.9, public_pct: null,
    diesel_maint_ppm: 14.6, electric_maint_ppm: 10.2,
    charger_cost: 46_000, grid_cost: 50_000, depot_grant: false, charger_life: 10,
    winter_pct: 20, weight_limited: false, driver_ppm: 74,
    arrive: 18, leave: 6, charger_kw: 150, spare_kw: 200, lease_years: 10,
  };
}

/** Changing the truck swaps in that truck's own figures and keeps everything about the operation. */
export const withTruck = (i: PlanInputs, truck: TruckClass): PlanInputs => withOldTruck({ ...i, truck, ...classDefaults(truck) }, i.old_truck);

/**
 * Compare with a new diesel, or with the one already on the drive. An owned truck starts at what a new one
 * is worth after five years, using the same resale assumption, until the fleet enters its own figure.
 */
export const withOldTruck = (i: PlanInputs, old: boolean): PlanInputs => {
  const d = defaultsFor(i.truck);
  return { ...i, old_truck: old, diesel_price: old ? (d.diesel_price * d.diesel_resale_pct) / 100 : d.diesel_price };
};

const LIMITS: { [K in keyof PlanInputs]?: [number, number] } = {
  trucks: [1, 500], miles_per_day: [1, 800], days_per_year: [1, 365], years: [1, 12],
  electric_price: [0, 1_000_000], diesel_price: [0, 1_000_000], electric_resale_pct: [0, 90], diesel_resale_pct: [0, 90], finance_pct: [0, 30],
  kwh_per_mile: [0.2, 6], mpg: [2, 40], diesel_ppl: [1, 500], depot_ppkwh: [0, 200], public_ppkwh: [0, 300], public_pct: [0, 100],
  diesel_maint_ppm: [0, 200], electric_maint_ppm: [0, 200], road_tax: [0, 10_000],
  charger_cost: [0, 1_000_000], grid_cost: [0, 20_000_000], charger_life: [1, 30],
  battery_kwh: [30, 2_000], winter_pct: [0, 60], diesel_payload_kg: [100, 40_000], electric_payload_kg: [100, 40_000], driver_ppm: [0, 500],
  arrive: [0, 23.5], leave: [0, 23.5], charger_kw: [3, 1_500], spare_kw: [0, 50_000], lease_years: [0, 100],
};
const WHOLE: (keyof PlanInputs)[] = ["trucks", "years", "days_per_year"];

/** Any saved or shared object becomes valid inputs: unknown, missing or out-of-range values are fixed. */
export function cleanPlan(x: unknown): PlanInputs {
  const src = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const truck = CLASS_IDS.includes(src.truck as TruckClass) ? (src.truck as TruckClass) : "artic44";
  const out = defaultsFor(truck) as unknown as Record<string, unknown>;
  for (const [k, lim] of Object.entries(LIMITS) as [keyof PlanInputs, [number, number]][]) {
    const v = src[k];
    if (k === "public_pct" && (v === null || v === undefined || v === "")) continue;
    if (v === undefined || v === null || v === "") continue;
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    const c = Math.min(lim[1], Math.max(lim[0], n));
    out[k] = WHOLE.includes(k) ? Math.round(c) : c;
  }
  for (const k of ["old_truck", "truck_grant", "depot_grant", "weight_limited"] as const) {
    if (src[k] !== undefined) out[k] = src[k] === true || src[k] === "1" || src[k] === "true";
  }
  return out as unknown as PlanInputs;
}

/** Only what differs from the defaults, so a shared link stays short. */
export function planToParams(i: PlanInputs): Record<string, string> {
  const d = defaultsFor(i.truck) as unknown as Record<string, unknown>;
  const out: Record<string, string> = { truck: i.truck };
  for (const [k, v] of Object.entries(i)) {
    if (k === "truck" || v === d[k] || v === null) continue;
    out[k] = v === true ? "1" : v === false ? "0" : String(v);
  }
  return out;
}

const LITRES_PER_GALLON = 4.54609;
/** Usable share of the battery on a normal day, leaving a reserve. */
export const USABLE = 0.85;
/** Energy lost between the meter and the battery. */
export const CHARGE_LOSS = 0.1;
export const DIESEL_KGCO2E = 2.58354;
export const GRID_KGCO2E = 0.13096;
/** Depot Charging Scheme, window 2 (11 Nov 2026 to 26 Feb 2027). Window 1 paid 70%; rates are expected to fall. */
export const DEPOT_GRANT = 0.6;

export interface RangePlan {
  /** Miles on one overnight charge, keeping a reserve. */
  miles: number;
  winter_miles: number;
  /** Miles a day beyond the overnight charge, on a normal and a winter day. */
  short: number;
  winter_short: number;
  /** kWh to add during a normal and a winter day. */
  topup_kwh: number;
  winter_topup_kwh: number;
  topup_min: number;
  winter_topup_min: number;
}
export const TOPUP_KW = 300;

export function rangePlan(i: PlanInputs): RangePlan {
  const miles = (i.battery_kwh * USABLE) / i.kwh_per_mile;
  const winterUse = i.kwh_per_mile / (1 - i.winter_pct / 100);
  const winter_miles = (i.battery_kwh * USABLE) / winterUse;
  const short = Math.max(0, i.miles_per_day - miles), winter_short = Math.max(0, i.miles_per_day - winter_miles);
  const topup_kwh = short * i.kwh_per_mile, winter_topup_kwh = winter_short * winterUse;
  return { miles, winter_miles, short, winter_short, topup_kwh, winter_topup_kwh, topup_min: (topup_kwh / TOPUP_KW) * 60, winter_topup_min: (winter_topup_kwh / TOPUP_KW) * 60 };
}

/** Share of energy from public charging: the fleet's own figure, or whatever the battery can't cover. */
export function publicShare(i: PlanInputs): number {
  if (i.public_pct !== null) return i.public_pct / 100;
  return i.miles_per_day > 0 ? rangePlan(i).short / i.miles_per_day : 0;
}

export interface LoadPlan { lost_kg: number; lost_pct: number; extra_trips_pct: number }
export function loadPlan(i: PlanInputs): LoadPlan {
  const lost_kg = Math.max(0, i.diesel_payload_kg - i.electric_payload_kg);
  return { lost_kg, lost_pct: (lost_kg / i.diesel_payload_kg) * 100, extra_trips_pct: Math.max(0, i.diesel_payload_kg / i.electric_payload_kg - 1) * 100 };
}

export interface CostSide {
  /** Price after any grant, less what it's worth at the end. */
  vehicle: number;
  finance: number;
  energy: number;
  maintenance: number;
  tax: number;
  charging: number;
  extra_trips: number;
  total: number;
  per_mile: number;
}
export interface CostPlan {
  /** Per truck, over the years kept. */
  electric: CostSide;
  diesel: CostSide;
  /** Positive when electric is cheaper. */
  saving: number;
  miles: number;
  grant: number;
  charger_grant: number;
  public_share: number;
  co2_saved_kg: number;
  /** Extra money needed on day one for the whole group, after grants. */
  upfront_extra: number;
}

/** Interest on money tied up: the average of what it cost and what it's worth at the end. */
const financeOn = (start: number, end: number, pct: number, years: number) => ((start + end) / 2) * (pct / 100) * years;

export function costPlan(i: PlanInputs): CostPlan {
  const f = CLASSES[i.truck];
  const miles = i.miles_per_day * i.days_per_year * i.years;
  const share = publicShare(i);
  const side = (s: Omit<CostSide, "total" | "per_mile">): CostSide => {
    const total = s.vehicle + s.finance + s.energy + s.maintenance + s.tax + s.charging + s.extra_trips;
    return { ...s, total, per_mile: total / miles };
  };

  const dEnd = i.diesel_price * (i.diesel_resale_pct / 100);
  const litres = (miles / i.mpg) * LITRES_PER_GALLON;
  const diesel = side({
    vehicle: i.diesel_price - dEnd, finance: financeOn(i.diesel_price, dEnd, i.finance_pct, i.years),
    energy: litres * (i.diesel_ppl / 100), maintenance: miles * (i.diesel_maint_ppm / 100), tax: i.road_tax * i.years, charging: 0, extra_trips: 0,
  });

  const grant = i.truck_grant ? Math.min(f.grant_cap, i.electric_price * 0.4) : 0;
  const net = i.electric_price - grant;
  const eEnd = i.electric_price * (i.electric_resale_pct / 100);
  // Depot energy is bought at the meter, so it includes charging losses. Public prices are for energy delivered.
  const kwh = miles * i.kwh_per_mile;
  const perKwh = ((1 - share) * (i.depot_ppkwh / (1 - CHARGE_LOSS)) + share * i.public_ppkwh) / 100;
  const chargers = i.charger_cost * i.trucks;
  const charger_grant = i.depot_grant ? Math.min(1_000_000, chargers * DEPOT_GRANT) : 0; // chargers and civils, not the grid connection
  const kit = (chargers - charger_grant + i.grid_cost) / i.trucks;
  const used = Math.min(1, i.years / i.charger_life);
  const charging = kit * used + financeOn(kit, kit * (1 - used), i.finance_pct, i.years);
  const extra = i.weight_limited ? loadPlan(i).extra_trips_pct / 100 : 0;
  const electric = side({
    vehicle: net - eEnd, finance: financeOn(net, eEnd, i.finance_pct, i.years),
    energy: kwh * perKwh, maintenance: miles * (i.electric_maint_ppm / 100), tax: 0, charging,
    extra_trips: extra * miles * (i.kwh_per_mile * perKwh + (i.electric_maint_ppm + i.driver_ppm) / 100),
  });

  const gridKwh = kwh * (1 + extra) * ((1 - share) / (1 - CHARGE_LOSS) + share);
  return {
    electric, diesel, saving: diesel.total - electric.total, miles, grant, charger_grant, public_share: share,
    co2_saved_kg: litres * DIESEL_KGCO2E - gridKwh * GRID_KGCO2E,
    upfront_extra: (net - i.diesel_price) * i.trucks + chargers - charger_grant + i.grid_cost,
  };
}

export interface CashAt { diesel: number; electric: number }
export interface CashStory {
  /** Money out per truck at a point in time, in years. Before the end nothing has been sold. */
  at(years: number): CashAt;
  /** Once the trucks are sold and unused charger life is counted: the same totals as costPlan. */
  end: CashAt;
  /** What electric claws back each year. Negative if it costs more to run. */
  yearly_gain: number;
  /** Years until electric has cost less in total, before any sale, or null if it doesn't. */
  crosses: number | null;
}
/** The same costs as costPlan, laid out in the order they're paid. */
export function cashStory(i: PlanInputs, c: CostPlan = costPlan(i)): CashStory {
  const kit = (i.charger_cost * i.trucks - c.charger_grant + i.grid_cost) / i.trucks;
  const start = { diesel: i.diesel_price, electric: i.electric_price - c.grant + kit };
  const back = { diesel: i.diesel_price * (i.diesel_resale_pct / 100), electric: i.electric_price * (i.electric_resale_pct / 100) + kit * (1 - Math.min(1, i.years / i.charger_life)) };
  const yearly = { diesel: (c.diesel.total - start.diesel + back.diesel) / i.years, electric: (c.electric.total - start.electric + back.electric) / i.years };
  const gap = start.electric - start.diesel, yearly_gain = yearly.diesel - yearly.electric;
  const when = gap <= 0 ? 0 : yearly_gain > 0 ? gap / yearly_gain : Infinity;
  return {
    at: (years) => { const t = Math.min(i.years, Math.max(0, years)); return { diesel: start.diesel + yearly.diesel * t, electric: start.electric + yearly.electric * t }; },
    end: { diesel: c.diesel.total, electric: c.electric.total },
    yearly_gain, crosses: when <= i.years ? when : null,
  };
}

/** The value of one input at which electric and diesel cost the same, or null if none in range does. */
export function breakEven(i: PlanInputs, key: "diesel_ppl" | "depot_ppkwh" | "miles_per_day" | "electric_price"): number | null {
  const range = { diesel_ppl: [20, 400], depot_ppkwh: [0, 120], miles_per_day: [10, 600], electric_price: [10_000, 900_000] }[key] as [number, number];
  const at = (v: number) => costPlan({ ...i, [key]: v }).saving;
  // Scan first: with more miles, public charging can turn a saving back into a cost.
  const N = 120, step = (range[1] - range[0]) / N;
  let best: number | null = null;
  for (let k = 0; k < N; k++) {
    let lo = range[0] + k * step, hi = lo + step;
    const a = at(lo);
    if (a === 0) return lo;
    if (a * at(hi) > 0) continue;
    for (let n = 0; n < 40; n++) { const mid = (lo + hi) / 2; if (at(mid) * a > 0) lo = mid; else hi = mid; }
    const v = (lo + hi) / 2;
    if (best === null || Math.abs(v - i[key]) < Math.abs(best - i[key])) best = v;
  }
  return best;
}

export interface WhatIf { label: string; saving: number }
/** One change at a time, to show which assumptions the answer rests on. */
export function whatIfs(i: PlanInputs): WhatIf[] {
  const s = (label: string, change: Partial<PlanInputs>): WhatIf => ({ label, saving: costPlan({ ...i, ...change }).saving });
  return [
    s("Diesel falls to its February 2026 price (118p a litre ex VAT)", { diesel_ppl: 118.3 }),
    s("Depot electricity costs 5p more per kWh", { depot_ppkwh: i.depot_ppkwh + 5 }),
    s("20 points more of the charging is public", { public_pct: Math.min(100, publicShare(i) * 100 + 20) }),
    s("The electric truck is worth nothing at the end", { electric_resale_pct: 0 }),
    i.truck_grant ? s("No truck grant", { truck_grant: false }) : s("With the truck grant", { truck_grant: true }),
    s("You keep the trucks two years longer", { years: Math.min(12, i.years + 2) }),
  ];
}

export interface DepotPlan {
  hours: number;
  /** kWh at the meter per truck per night, and for all of them. */
  kwh_each: number;
  kwh_all: number;
  /** Every charger at full power at once. */
  flat_out_kw: number;
  flat_out_hours: number;
  /** The same energy spread over the whole stay. */
  shared_kw: number;
  shared_each_kw: number;
  /** False when even full power can't refill a truck in the time it's parked. */
  charger_ok: boolean;
  fits: "flat_out" | "shared" | "no";
  trucks_now: number;
  /** Storage that would cover the gap overnight, if the site has spare power by day to fill it. */
  battery_kwh: number;
}
export function depotPlan(i: PlanInputs): DepotPlan {
  const hours = ((i.leave - i.arrive + 24) % 24) || 24;
  const kwh_each = Math.min(i.battery_kwh, i.miles_per_day * i.kwh_per_mile * (1 - publicShare(i))) / (1 - CHARGE_LOSS);
  const kwh_all = kwh_each * i.trucks;
  const flat_out_kw = i.charger_kw * i.trucks;
  const shared_each_kw = kwh_each / hours, shared_kw = kwh_all / hours;
  const charger_ok = i.charger_kw >= shared_each_kw - 1e-9;
  return {
    hours, kwh_each, kwh_all, flat_out_kw, flat_out_hours: kwh_each / i.charger_kw, shared_kw, shared_each_kw, charger_ok,
    fits: !charger_ok ? "no" : i.spare_kw >= flat_out_kw ? "flat_out" : i.spare_kw >= shared_kw ? "shared" : "no",
    trucks_now: kwh_each > 0 ? Math.min(i.trucks, Math.floor((i.spare_kw * hours) / kwh_each + 1e-9)) : i.trucks,
    battery_kwh: Math.max(0, shared_kw - i.spare_kw) * hours,
  };
}

export interface NightAt { kw: number; level: number; done: boolean }
/** One moment in the night, `h` hours after the trucks get back: site power, and each battery from 0 to 1. */
export function nightAt(i: PlanInputs, mode: "flat_out" | "shared", h: number, d: DepotPlan = depotPlan(i)): NightAt {
  const each = mode === "flat_out" ? i.charger_kw : Math.min(i.charger_kw, d.shared_each_kw);
  const t = Math.min(d.hours, Math.max(0, h)), done = each * t >= d.kwh_each - 1e-6;
  const used = d.kwh_each * (1 - CHARGE_LOSS), added = Math.min(d.kwh_each, each * t) * (1 - CHARGE_LOSS);
  return { kw: done || t >= d.hours ? 0 : each * i.trucks, level: Math.min(1, Math.max(0, 1 - (used - added) / i.battery_kwh)), done };
}

export interface DayLeg { kind: "drive" | "charge"; miles: number; kwh: number; from: number; to: number }
/** The working day as legs: drive until the reserve, top up just enough for the rest, drive on. */
export function dayLegs(i: PlanInputs, winter: boolean): DayLeg[] {
  const r = rangePlan(i), range = winter ? r.winter_miles : r.miles, perMile = (i.battery_kwh * USABLE) / range;
  const legs: DayLeg[] = [];
  let left = i.miles_per_day, level = 1;
  while (left > 1e-6 && legs.length < 40) {
    const go = Math.min(left, ((level - (1 - USABLE)) * i.battery_kwh) / perMile), to = level - (go * perMile) / i.battery_kwh;
    legs.push({ kind: "drive", miles: go, kwh: go * perMile, from: level, to });
    level = to; left -= go;
    if (left > 1e-6) {
      const kwh = Math.min(left * perMile, USABLE * i.battery_kwh);
      legs.push({ kind: "charge", miles: 0, kwh, from: level, to: level + kwh / i.battery_kwh });
      level += kwh / i.battery_kwh;
    }
  }
  return legs;
}

export type CheckState = "ok" | "warn" | "bad";
export interface Check { id: "money" | "power" | "range" | "load" | "lease"; title: string; state: CheckState; text: string }

const n0 = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 }).format(n);
const gbp = (n: number) => `£${n0(Math.abs(Math.round(n / 100) * 100))}`;

/** What to sort out before ordering, worst first where it matters. */
export function checks(i: PlanInputs): Check[] {
  const c = costPlan(i), d = depotPlan(i), r = rangePlan(i), l = loadPlan(i);
  const thin = Math.abs(c.saving) < c.diesel.total * 0.1;
  return [
    { id: "money", title: "Cost", state: thin ? "warn" : c.saving > 0 ? "ok" : "bad",
      text: thin ? "Too close to call. Small changes in fuel, electricity or resale value would tip it either way." : c.saving > 0 ? `Electric comes out ${gbp(c.saving)} cheaper per truck over ${i.years} years.` : `Electric comes out ${gbp(c.saving)} dearer per truck over ${i.years} years.` },
    { id: "power", title: "Depot power", state: d.fits === "no" ? "bad" : d.fits === "shared" ? "warn" : "ok",
      text: !d.charger_ok ? `Your chargers are too small: each truck needs at least ${n0(Math.ceil(d.shared_each_kw))} kW for the whole stay.` : d.fits === "flat_out" ? "Your spare supply covers every charger at full power." : d.fits === "shared" ? "Enough power if the chargers share it through the night. Not enough if they all run flat out." : `Spare power covers about ${d.trucks_now} of ${i.trucks} trucks. Talk to your network operator before you order.` },
    { id: "range", title: "Range", state: r.short > 0 ? "bad" : r.winter_short > 0 ? "warn" : "ok",
      text: r.short > 0 ? `About ${n0(r.short)} miles a day need a top-up on the road.` : r.winter_short > 0 ? `Fine on a normal day. On a cold day you'd need to top up about ${n0(r.winter_short)} miles.` : "One overnight charge covers the day, including in winter." },
    { id: "load", title: "Payload", state: l.lost_kg <= 0 || !i.weight_limited ? "ok" : l.extra_trips_pct > 5 ? "bad" : "warn",
      text: l.lost_kg <= 0 ? "No payload lost." : i.weight_limited ? `${n0(l.lost_kg)} kg less per load means about ${n0(l.extra_trips_pct)}% more trips.` : `${n0(l.lost_kg)} kg less payload. That only matters if your loads reach the weight limit before the trailer is full.` },
    { id: "lease", title: "Depot lease", state: i.lease_years >= i.charger_life ? "ok" : i.lease_years >= i.years ? "warn" : "bad",
      text: i.lease_years >= i.charger_life ? "Long enough for the chargers to pay their way. If you rent, you'll still need the landlord's consent." : i.lease_years >= i.years ? "Outlasts the trucks but not the chargers. Agree with the landlord who keeps them." : "Ends before the trucks do. Sort out the lease before you spend on chargers." },
  ];
}

const hhmm = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}:${h % 1 ? "30" : "00"}`;

/** A first message to the local network operator, with the numbers it will ask for. */
export function networkOperatorMessage(i: PlanInputs): string {
  const d = depotPlan(i);
  return [
    "Subject: Budget estimate for charging electric trucks at our depot",
    "",
    "Hello,",
    "",
    `We're planning to run ${i.trucks} electric ${i.trucks === 1 ? "truck" : "trucks"} from our depot at [address and postcode], and would like a budget estimate before we order anything.`,
    "",
    `- Chargers: ${i.trucks} x ${n0(i.charger_kw)} kW`,
    `- Trucks parked: ${hhmm(i.arrive)} to ${hhmm(i.leave)}`,
    `- Energy needed: about ${n0(d.kwh_all)} kWh a night`,
    `- Power needed with load management: about ${n0(Math.ceil(d.shared_kw))} kW`,
    `- Power needed if every charger ran at full power: ${n0(d.flat_out_kw)} kW`,
    "- Our meter number (MPAN): [from your electricity bill]",
    "- Our current agreed capacity: [kVA, from your electricity bill]",
    "",
    "Could you tell us:",
    "1. How much spare capacity is there at our site now, and what could we add without reinforcement?",
    "2. What would each option cost, and how long would it take?",
    "3. Do you offer a flexible or profiled connection, with more power overnight than in the day?",
    "4. Is any reinforcement cost shared with you or with later customers?",
    "",
    "Thank you,",
    "[name, company, phone]",
  ].join("\n");
}

const cell = (s: string | number) => { const t = String(s); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
export function planCsv(i: PlanInputs): string {
  const c = costPlan(i), d = depotPlan(i), r = rangePlan(i), l = loadPlan(i);
  const row = (...x: (string | number)[]) => x.map(cell).join(",");
  const m = (n: number) => n.toFixed(0);
  const COSTS: [string, keyof CostSide][] = [["Truck, less resale value", "vehicle"], ["Finance", "finance"], ["Fuel or electricity", "energy"], ["Maintenance", "maintenance"], ["Vehicle tax and HGV levy", "tax"], ["Chargers and grid", "charging"], ["Extra trips", "extra_trips"], ["Total", "total"]];
  return [
    row("Switch planner estimate", `${i.trucks} x ${CLASSES[i.truck].label}`),
    row("GBP ex VAT, per truck over", `${i.years} years`, `${m(c.miles)} miles`),
    "",
    row("Cost", i.old_truck ? "Diesel you have now" : "New diesel", "Electric"),
    ...COSTS.map(([label, k]) => row(label, m(c.diesel[k]), m(c.electric[k]))),
    row("Pence per mile", (c.diesel.per_mile * 100).toFixed(1), (c.electric.per_mile * 100).toFixed(1)),
    row("Electric saving per truck", "", m(c.saving)),
    row("Extra money needed up front, whole group", "", m(c.upfront_extra)),
    row("kg CO2e avoided per truck", "", m(c.co2_saved_kg)),
    "",
    row("Depot power, kW, managed", m(Math.ceil(d.shared_kw))), row("Depot power, kW, flat out", m(d.flat_out_kw)), row("kWh a night", m(d.kwh_all)),
    row("Range on one charge, miles", m(r.miles)), row("Winter range, miles", m(r.winter_miles)), row("Payload lost, kg", m(l.lost_kg)),
    "",
    row("Assumption", "Value"),
    ...Object.entries(i).map(([k, v]) => row(k, v === null ? "auto" : String(v))),
  ].join("\n");
}

export interface Source { what: string; text: string; url?: string; link?: string }
export const SOURCES: Source[] = [
  { what: "Truck prices", text: "Artics use Transport & Environment's 2026 figures: €265,000 electric and €120,000 diesel, converted to pounds. Rigids are the top and bottom of Green Alliance's UK range. Use your dealer's quote.", url: "https://trans.info/en/e-trucks-diesel-tco-eu-markets-te-519208", link: "T&E figures" },
  { what: "Truck grant", text: "Zero Emission Truck Grant: 40% of the price, up to £81,000 over 26 tonnes, £52,000 for 18 to 26 tonnes and £37,000 for 12 to 18 tonnes.", url: "https://twentyforty.uk/grant-funding-fleet-decarbonisation", link: "Grant bands" },
  { what: "Depot Charging Scheme", text: "Off unless you switch it on. 60% of chargers and groundworks, up to £1 million per organisation, in the round that closes on 26 February 2027. The grid connection isn't covered.", url: "https://find-government-grants.service.gov.uk/grants/depot-charging-scheme-1", link: "GOV.UK Find a grant" },
  { what: "Energy use", text: "Electric artics 1.2 kWh per km, from the RHA's payload study. Rigids use this app's trip planner figure. Diesel artics 8.3 mpg.", url: "https://www.rha.uk.net/Portals/0/Campaigns/Publications/RHA-Payload-loss-survey-report_230326_web-spreads.pdf", link: "RHA study" },
  { what: "Diesel price", text: "183p a litre, the UK average in mid-December 2026 (RAC), less VAT. If you buy in bulk, use your own price.", url: "https://petrolprices.co.uk/petrol-below-150p-diesel-dearest-christmas-december-2026.php", link: "RAC averages" },
  { what: "Electricity prices", text: "Depot: 24.5p per kWh, the average business price in April to June 2026 (DESNZ). Public: 39.9p, Milence's UK price.", url: "https://milence.com/charging-tariffs/", link: "Milence prices" },
  { what: "Maintenance", text: "Diesel 14.6p a mile, from the RHA's artic study. Electric about 30% lower, from the ICCT.", url: "https://theicct.org/wp-content/uploads/2021/11/tco-bets-europe-1-nov21.pdf", link: "ICCT study" },
  { what: "Chargers and grid", text: "£46,000 per truck is Cenex's 2026 average for a first depot charger, before grid work. The £50,000 for the grid is a placeholder: real quotes run from about £10,000 to £5 million.", url: "https://motortransport.co.uk/freightcarbonzero/your-first-ehgv-charger-could-cost-46000-then-comes-the-grid/91028.article", link: "Cenex estimate" },
  { what: "Vehicle tax and levy", text: "The April 2026 GOV.UK table: £1 vehicle tax plus the HGV levy for a Euro VI truck. Zero-emission trucks pay neither.", url: "https://assets.publishing.service.gov.uk/media/69b04c8f24c6431b84f0e40f/v149x1-rates-of-vehicle-tax-april-2026.pdf", link: "V149/1 table" },
  { what: "Payload", text: "Artics use the RHA's comparison of Volvo tractor units. Rigid payloads are rough guides, so use your own plated weights.", url: "https://www.rha.uk.net/Portals/0/Campaigns/Publications/RHA-Payload-loss-survey-report_230326_web-spreads.pdf", link: "RHA study" },
  { what: "Our own assumptions", text: "Resale values (35% diesel, a cautious 25% electric), 7% finance, a 10-year charger life, battery sizes, 85% of the battery usable, 10% charging losses and 20% less range in winter. There's no mature used market yet, so treat resale as the least certain figure here. The truck you have now starts at 35% of a new one's price, the same as our five-year resale figure, so put in what yours is worth. Insurance is left out." },
];
