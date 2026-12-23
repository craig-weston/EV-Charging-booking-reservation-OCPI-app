// docs/booking-rules.md states numbers and behaviour. This keeps them true.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildOptions, buildTariffs } from "../server/sim/seed";
import { LATE_BY_MIN, LORRY_KMH, ROAD_FACTOR } from "../shared/booking/overlap";
import { deadlines } from "../shared/booking/terms";
import type { BookingRow } from "../shared/model";
import { summarizeTariffs } from "../shared/booking/tariffs";

import { harness } from "./helpers";

const doc = readFileSync(new URL("../docs/booking-rules.md", import.meta.url), "utf8");

/** The simulated operators' rules, one row per site, as the document shows them. */
function rulesTable(): string[] {
  const seen = new Set<string>();
  const rows: string[] = [];
  for (const o of buildOptions()) {
    if (seen.has(o.site.id)) continue;
    seen.add(o.site.id);
    const t = o.bl.booking_terms!, f = summarizeTariffs(buildTariffs(o.site))!;
    rows.push(`| ${o.site.name} | ${t.change_not_allowed ? "No changes" : t.change_until_minutes} | ${t.cancel_until_minutes} | ${t.early_start_allowed ? t.early_start_time : 0} | ${t.noshow_timeout} | ${t.late_stop_allowed ? t.late_stop_time : 0} | ${t.min_booking_duration}–${t.max_booking_duration} | £${f.cancelFee} | £${f.noShowFee} |`);
  }
  return rows;
}

test("the document's table matches the simulated operators", () => {
  if (process.env.PRINT_RULES) console.log(rulesTable().join("\n"));
  for (const row of rulesTable()) assert.ok(doc.includes(row), `docs/booking-rules.md should have: ${row}`);
});

test("the example timeline is what the app works out", () => {
  const t = buildOptions().find((o) => o.site.id === "VHL-DAV")!.bl.booking_terms!;
  const d = deadlines(t, "2026-10-28T13:00:00Z", "2026-10-28T13:45:00Z");
  const at = (x: Date | null) => x!.toISOString().slice(11, 16);
  for (const [time, text] of [[at(d.cancelFreeUntil), "cancel for free"], [at(d.changeUntil), "ask for a new time"], [at(d.arriveFrom), "may arrive"], [at(d.noShowAt), "no-show"], [at(d.stopBy), "must have left"]]) {
    assert.match(doc, new RegExp(`\\| ${time} \\|[^\\n]*${text}`), `${time}: ${text}`);
  }
  // What the document says happens when an operator leaves a rule out.
  const none = deadlines({ supported_access_methods: [] } as never, "2026-10-28T13:00:00Z", "2026-10-28T13:45:00Z");
  assert.deepEqual([at(none.cancelFreeUntil), at(none.changeUntil), at(none.arriveFrom), none.noShowAt, at(none.stopBy)], ["13:00", "13:00", "13:00", null, "13:45"]);
});

test("a confirmation that arrives after we gave up still counts", async () => {
  const h = await harness();
  await h.api("POST", "/api/admin/simulator/connect");
  const v = (await h.api<{ id: string }[]>("GET", `/api/fleets/${h.fleetId}/vehicles`)).data[0];
  const { data } = await h.api<{ options: { book: object }[] }>("GET", `/api/fleets/${h.fleetId}/slots?vehicle_id=${v.id}`);
  const real = h.ctx.transport;
  // The operator gets the request, but its answer never reaches us and nor, yet, does its update.
  h.ctx.transport = async (r) => {
    if (r.method === "POST" && /\/sim\/.*\/bookings/.test(r.url)) { await real(r); throw new Error("timed out"); }
    if (/\/ocpi\//.test(r.url)) throw new Error("offline");
    return real(r);
  };
  const b = (await h.api<BookingRow>("POST", `/api/fleets/${h.fleetId}/bookings`, data.options[0].book)).data;
  assert.equal(b.reservation_status, "FAILED");
  await h.ctx.flush();
  h.ctx.transport = real;
  const sim = await h.store.getSimState<{ bookings: { booking: { id: string; country_code: string; party_id: string; reservation_status: string } }[]; reg: { emsp_token: string } }>("cpo");
  const theirs = sim!.bookings[0].booking;
  assert.equal(theirs.reservation_status, "RESERVED");
  const { authHeader } = await import("../server/ocpi/http");
  const res = await real(new Request(`${h.ctx.baseUrl}/ocpi/emsp/2.3.0/bookings/${theirs.country_code}/${theirs.party_id}/${theirs.id}`, { method: "PUT", headers: { "Content-Type": "application/json", Authorization: authHeader(sim!.reg.emsp_token), "X-Request-ID": "r", "X-Correlation-ID": "c" }, body: JSON.stringify(theirs) }));
  assert.ok(res.ok, await res.text());
  assert.equal((await h.store.getBooking(b.id))!.reservation_status, "RESERVED");
});

test("the driving time assumptions are the ones the document gives", () => {
  assert.ok(doc.includes(`straight line plus ${Math.round((ROAD_FACTOR - 1) * 100)}%, at ${LORRY_KMH} km/h`) && doc.includes(`${LATE_BY_MIN} minutes late or more`));
});
