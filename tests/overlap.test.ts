// Double booking: one truck, two places at the same time. A warning that can be overridden.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BookingRow, Vehicle } from "../shared/model";
import { clashes } from "../shared/booking/overlap";
import { harness } from "./helpers";

const row = (id: string, from: string, to: string, status = "RESERVED", x: object = {}) =>
  ({ id, vehicle_id: "t1", reservation_status: status, start_at: `2026-10-28T${from}:00Z`, end_at: `2026-10-28T${to}:00Z`, session: null, ...x }) as BookingRow;
const at = (t: string) => new Date(`2026-10-28T${t}:00Z`);

test("clashes: only this truck's live bookings that share time", () => {
  const all = [row("late", "13:30", "14:00"), row("a", "13:00", "13:45"), row("done", "13:00", "13:45", "FULFILLED", { session: { status: "COMPLETED" } }), row("now", "12:30", "13:15", "FULFILLED", { session: { status: "ACTIVE" } }),
    row("gone", "13:00", "13:45", "CANCELED"), row("missed", "13:00", "13:45", "NO_SHOW"), row("no", "13:00", "13:45", "REJECTED"), row("other", "13:00", "13:45", "RESERVED", { vehicle_id: "t2" })];
  const ids = (from: string, to: string, ignore: string[] = []) => clashes(all, "t1", at(from), at(to), ignore).map((b) => b.id);
  assert.deepEqual(ids("13:00", "13:45"), ["now", "a", "late"]);
  assert.deepEqual(ids("14:00", "15:00"), [], "back to back is fine");
  assert.deepEqual(ids("11:00", "12:30"), []);
  assert.deepEqual(ids("12:00", "16:00", ["a"]), ["now", "late"], "a booking doesn't clash with itself when it moves");
  assert.deepEqual(clashes(all, null, at("13:00"), at("14:00")), []);
  // The same moment written with an offset is still the same moment.
  assert.equal(clashes([{ ...row("bst", "13:00", "13:45"), start_at: "2026-10-28T14:00:00+01:00", end_at: "2026-10-28T14:45:00+01:00" }], "t1", at("13:15"), at("13:30")).length, 1);
});

test("API: a second booking at the same time is refused until it's confirmed; so is a move", async () => {
  const h = await harness();
  await h.api("POST", "/api/admin/simulator/connect");
  const trucks = (await h.api<Vehicle[]>("GET", `/api/fleets/${h.fleetId}/vehicles`)).data;
  const t = trucks.find((v) => v.plate === "PN74 EVH")!, other = trucks.find((v) => v.plate === "KX25 HGV")!;
  type Opt = { site: { name: string }; already_booked: { booking_id: string } | null; book: { start_at: string; end_at: string } & Record<string, unknown> };
  const find = async (id = t.id, when = "2026-10-21T13:00:00Z") => (await h.api<{ options: Opt[] }>("GET", `/api/fleets/${h.fleetId}/slots?vehicle_id=${id}&at=${when}&flex_minutes=0`)).data.options;
  const B = `/api/fleets/${h.fleetId}/bookings`;
  const options = await find();
  assert.ok(options.every((o) => o.already_booked === null));
  const first = await h.api<BookingRow>("POST", B, options[0].book);
  assert.equal(first.status, 201);
  await h.ctx.flush();

  const again = await h.api<BookingRow>("POST", B, options[1].book) as { status: number; error?: { message: string; code?: string } };
  assert.deepEqual([again.status, again.error?.code], [409, "TRUCK_ALREADY_BOOKED"]);
  assert.match(again.error!.message, /PN74 EVH is already booked at .+14:00.+14:45/, "local time at the site, and where");
  assert.equal(h.store.data.bookings.length, 1, "nothing was sent");
  assert.ok((await find()).every((o) => o.already_booked?.booking_id === first.data.id), "a search shows it too");
  assert.ok((await find(other.id)).every((o) => o.already_booked === null), "another truck is free");
  assert.equal((await h.api("POST", B, { ...options[1].book, vehicle_id: other.id })).status, 201);

  assert.equal((await h.api("POST", B, { ...options[1].book, allow_overlap: "true" })).status, 409, "only a real yes counts");
  assert.equal((await h.api("POST", B, { ...options[1].book, allow_overlap: true })).status, 201);

  // Moving a booking onto another one, and moving it within its own time.
  const later = (await find(t.id, "2026-10-21T17:00:00Z"))[0].book;
  const second = await h.api<BookingRow>("POST", B, later);
  await h.ctx.flush();
  const C = `${B}/${second.data.id}/change`;
  const move = { start_at: options[0].book.start_at, end_at: options[0].book.end_at };
  assert.equal((await h.api("POST", C, move)).status, 409);
  assert.equal((await h.api("POST", C, { start_at: new Date(Date.parse(later.start_at) + 15 * 60_000).toISOString(), end_at: new Date(Date.parse(later.end_at) + 15 * 60_000).toISOString() })).status, 200);
  await h.ctx.flush();
  assert.equal((await h.api("POST", C, { ...move, allow_overlap: true })).status, 200);
});
