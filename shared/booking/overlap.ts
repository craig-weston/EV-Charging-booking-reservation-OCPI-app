// One truck can't charge in two places at once. Finds the bookings a new time would clash with, for
// the booking screens and the API. It's a warning, not a ban: a planner may hold a spare on purpose.
import type { BookingRow } from "../model";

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
