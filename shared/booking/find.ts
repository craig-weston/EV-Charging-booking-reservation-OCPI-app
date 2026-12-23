// "Which bays can this truck book around this time?", worked out for a fleet's own systems
// (GET /api/fleets/{id}/slots), so they don't have to read OCPI calendars, vehicle limits and
// tariffs themselves. The same matching rules as the Book screen.
import type { NetworkSnapshot, Vehicle } from "../model";
import type { BookingLocation, ConnectorType, Location, Tariff } from "../ocpi/types";
import { averageEnergyPrice } from "../energy/price";
import { haversineKm, iso, upper } from "../util";
import { assess } from "./compat";
import { durationLimits, suggestSlots } from "./slots";
import { estimateCost, summarizeTariffs } from "./tariffs";
import { deadlines } from "./terms";

export interface FindInput {
  at: Date;
  minutes: number;
  /** How far the start may move from `at`, either way. */
  flexMinutes: number;
  near?: { lat: number; lon: number; radiusKm: number } | null;
  limit: number;
  timeZone?: string;
}

export interface BayOption {
  site: { name: string; address: string; city: string; postal_code: string | null; lat: number; lon: number; operator: string; distance_km: number | null };
  start_at: string;
  end_at: string;
  /** Minutes from the time asked for; negative is earlier. */
  shift_minutes: number;
  connector: ConnectorType | null;
  /** What this truck can draw here: the lower of the charger's and the truck's limits. */
  power_kw: number | null;
  /** The plate opens the gate and the charger starts by itself: nothing for the driver to do. */
  hands_free: boolean;
  /** What the driver should know, e.g. a gate code or no reefer socket. */
  notes: string[];
  /** The operator's published prices, before any platform margin. Energy is an estimate for the slot. */
  price: { currency: string; per_kwh: number | null; booking_fee: number; estimated_kwh: number | null; estimated_total: number | null; tax_included: boolean | null } | null;
  /** The operator's rules for this slot, as actual times (docs/booking-rules.md). */
  rules: {
    /** Last moment to ask for a new time. Null: this operator doesn't allow changes. */
    change_until: string | null;
    free_cancel_until: string;
    /** The earliest the truck may arrive. */
    arrive_from: string;
    /** The operator may release the bay after this if the truck hasn't arrived. Null: no time published. */
    held_until: string | null;
    leave_by: string;
    /** Null where the operator hasn't published a fee. In price.currency. */
    fees: { late_cancel: number | null; no_show: number | null; overstay_per_hour: number | null };
    terms_url: string | null;
  };
  /** Post this to /bookings as it is to book the slot. */
  book: { vehicle_id: string; cpo_country_code: string; cpo_party_id: string; booking_location_id: string; start_at: string; end_at: string };
}

export function findBays(net: NetworkSnapshot, vehicle: Vehicle, q: FindInput, now: Date): BayOption[] {
  const key = (cc: string, pid: string, id: string) => `${upper(cc)}|${upper(pid)}|${id}`;
  const locs = new Map<string, Location>(net.locations.map((o) => [key(o.country_code, o.party_id, o.id), o.data]));
  const tariffs = new Map<string, Tariff>(net.tariffs.map((o) => [key(o.country_code, o.party_id, o.id), o.data]));
  const names = new Map(net.operators.map((o) => [`${o.country_code}|${o.party_id}`, o.name]));
  const out: BayOption[] = [];
  for (const { data: bl } of net.booking_locations as { data: BookingLocation }[]) {
    const loc = locs.get(key(bl.country_code, bl.party_id, bl.location_id));
    if (!loc) continue;
    const lat = Number(loc.coordinates.latitude), lon = Number(loc.coordinates.longitude);
    const distance = q.near ? haversineKm(q.near.lat, q.near.lon, lat, lon) : null;
    if (q.near && distance! > q.near.radiusKm) continue;
    const a = assess(vehicle, bl, loc);
    if (!a.ok) continue;
    const lim = durationLimits(bl);
    // Operators sell time in steps and with a minimum: round up, never down.
    const minutes = Math.max(lim.min, Math.ceil(q.minutes / lim.step) * lim.step);
    if (minutes > lim.max) continue;
    const slot = suggestSlots(bl, q.at, minutes, now, { count: 1, horizonMin: q.flexMinutes })[0];
    if (!slot || Math.abs(slot.deltaMin) > q.flexMinutes) continue;
    const ts = (bl.tariff_ids ?? []).map((id) => tariffs.get(key(bl.country_code, bl.party_id, id))).filter((t): t is Tariff => !!t);
    const sum = summarizeTariffs(ts);
    const perKwh = ts.length ? averageEnergyPrice(ts, slot.start, slot.end, q.timeZone ?? loc.time_zone ?? "Europe/London") ?? sum?.energyPerKwh ?? null : null;
    const est = estimateCost(sum, minutes, a.usableKw, vehicle.battery_kwh, perKwh);
    const start_at = iso(slot.start), end_at = iso(slot.end);
    const dl = deadlines(bl.booking_terms, slot.start, slot.end);
    out.push({
      site: {
        name: loc.name ?? bl.location_id, address: loc.address, city: loc.city, postal_code: loc.postal_code ?? null, lat, lon,
        operator: loc.operator?.name ?? names.get(`${upper(bl.country_code)}|${upper(bl.party_id)}`) ?? `${bl.country_code}*${bl.party_id}`,
        distance_km: distance === null ? null : Math.round(distance * 10) / 10,
      },
      start_at, end_at, shift_minutes: slot.deltaMin,
      connector: a.connector, power_kw: a.usableKw, hands_free: a.zeroTouch, notes: a.issues.map((x) => x.text),
      price: sum ? {
        currency: sum.currency, per_kwh: perKwh === null ? null : Math.round(perKwh * 10_000) / 10_000, booking_fee: est.booking, estimated_kwh: est.kwh, estimated_total: est.total,
        tax_included: sum.taxIncluded === "YES" ? true : sum.taxIncluded === "NO" ? false : null,
      } : null,
      rules: {
        change_until: dl.changeUntil && iso(dl.changeUntil), free_cancel_until: iso(dl.cancelFreeUntil), arrive_from: iso(dl.arriveFrom),
        held_until: dl.noShowAt && iso(dl.noShowAt), leave_by: iso(dl.stopBy),
        fees: { late_cancel: sum?.cancelFee ?? null, no_show: sum?.noShowFee ?? null, overstay_per_hour: sum?.overtimePerHour ?? null },
        terms_url: bl.booking_terms?.booking_terms ?? null,
      },
      book: { vehicle_id: vehicle.id, cpo_country_code: upper(bl.country_code), cpo_party_id: upper(bl.party_id), booking_location_id: bl.id, start_at, end_at },
    });
  }
  // Nearest first when a place was given, otherwise closest to the time; then the cheapest.
  const off = (o: BayOption) => Math.abs(o.shift_minutes);
  const cost = (o: BayOption) => o.price?.estimated_total ?? Infinity;
  out.sort((x, y) => (q.near ? x.site.distance_km! - y.site.distance_km! : 0) || off(x) - off(y) || cost(x) - cost(y));
  return out.slice(0, q.limit);
}

