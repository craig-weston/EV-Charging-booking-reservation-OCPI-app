// One truck can't charge in two places at once, or cross the country in ten minutes. Finds the bookings
// a new time would clash with, for the booking screens and the API. It's a warning, not a ban: a planner may hold a spare on purpose.
import type { BookingRow } from "../model";
import { haversineKm } from "../util";

type Booked = Pick<BookingRow, "id" | "vehicle_id" | "reservation_status" | "start_at" | "end_at" | "session">;

/** Still ahead or under way: the truck is expected there, or is there now. */
const holds = (b: Booked) => b.reservation_status === "PENDING" || b.reservation_status === "RESERVED"
  || (b.reservation_status === "FULFILLED" && b.session?.status !== "COMPLETED");

/** This truck's bookings that share any time with [start, end), earliest first. Back to back is fine. */
export function clashes<T extends Booked>(bookings: T[], vehicleId: string | null | undefined, start: Date, end: Date, ignore: (string | null | undefined)[] = []): T[] {
  if (!vehicleId) return [];
  return bookings
    .filter((b) => b.vehicle_id === vehicleId && !ignore.includes(b.id) && holds(b) && Date.parse(b.start_at) < end.getTime() && Date.parse(b.end_at) > start.getTime())
    .sort((a, b) => a.start_at.localeCompare(b.start_at));
}

// ---- time to drive between bookings

/** How the trip planner estimates a drive without a real route: straight line plus 20%, at 70 km/h. */
export const ROAD_FACTOR = 1.2;
export const LORRY_KMH = 70;
/** It's a rough estimate, so only speak up when the truck would be at least this late. */
export const LATE_BY_MIN = 10;

export interface Place { lat: number; lon: number }
export interface TightDrive<T> {
  booking: T;
  /** The other booking comes before the new one, or after it. */
  other: "before" | "after";
  km: number;
  drive_minutes: number;
  /** Time between the two bookings. */
  gap_minutes: number;
}

/**
 * The truck's booking just before or just after [start, end) that it can't drive to or from in time,
 * going by the estimate. The worse of the two, or null. Overlaps are for `clashes`. Breaks aren't counted.
 */
export function tooTight<T extends Booked>(bookings: T[], vehicleId: string | null | undefined, here: Place | null, start: Date, end: Date, placeOf: (b: T) => Place | null, ignore: (string | null | undefined)[] = []): TightDrive<T> | null {
  if (!vehicleId || !here || !(end > start)) return null;
  const own = bookings.filter((b) => b.vehicle_id === vehicleId && !ignore.includes(b.id) && holds(b));
  const before = own.filter((b) => Date.parse(b.end_at) <= start.getTime()).sort((a, b) => Date.parse(b.end_at) - Date.parse(a.end_at))[0];
  const after = own.filter((b) => Date.parse(b.start_at) >= end.getTime()).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))[0];
  const check = (b: T | undefined, other: "before" | "after"): TightDrive<T> | null => {
    const there = b && placeOf(b);
    if (!b || !there) return null;
    const km = haversineKm(here.lat, here.lon, there.lat, there.lon) * ROAD_FACTOR;
    const gap = other === "before" ? start.getTime() - Date.parse(b.end_at) : Date.parse(b.start_at) - end.getTime();
    return { booking: b, other, km: Math.round(km), drive_minutes: Math.round((km / LORRY_KMH) * 60), gap_minutes: Math.round(gap / 60_000) };
  };
  const late = (t: TightDrive<T>) => t.drive_minutes - t.gap_minutes;
  return [check(before, "before"), check(after, "after")]
    .filter((t): t is TightDrive<T> => !!t && late(t) >= LATE_BY_MIN)
    .sort((a, b) => late(b) - late(a))[0] ?? null;
}
