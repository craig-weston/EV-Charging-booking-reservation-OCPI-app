// What the chargers measured: meter readings from OCPP 1.6 and 2.x, the half-hourly log, energy over
// a window, the truck's charge through its charger, grid events paid on measured delivery, and the
// simulator's meters.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DepotDispatch, Vehicle } from "../shared/model";
import type { DepotVisit } from "../shared/energy/depot";
import type { ChargerNow } from "../shared/energy/chargers";
import { socFromCharger } from "../shared/energy/chargers";
import { depotMeasured, halfHourly, measuredBetween, meterFrame, meterReports, mergeReading, slotOf, type MeasuredByCharger, type MeterReading } from "../shared/energy/meter";
import { measuredDelivery } from "../server/flex";
import type { DepotPlanView } from "../server/depot";
import { harness, type Harness } from "./helpers";

const NOW = "2026-10-29T15:00:00Z";
const at = (min: number) => new Date(Date.parse(NOW) + min * 60_000).toISOString().replace(".000Z", "Z");
type Plan = DepotPlanView & { dispatch: DepotDispatch | null; chargers: Record<string, ChargerNow>; measured: MeasuredByCharger };

test("meter readings: OCPP 2.x units and multipliers, 1.6, TransactionEvent, per-phase values skipped", () => {
  const now = new Date(NOW);
  const two = meterReports("MeterValues", { evseId: 2, meterValue: [{ timestamp: at(-1), sampledValue: [
    { value: 1234567, measurand: "Energy.Active.Import.Register", unitOfMeasure: { unit: "Wh" } },
    { value: 12.5, measurand: "Energy.Active.Export.Register", unitOfMeasure: { unit: "Wh", multiplier: 3 } },
    { value: 148, measurand: "Power.Active.Import", unitOfMeasure: { unit: "kW" } },
    { value: 50, measurand: "Power.Active.Import", phase: "L1", unitOfMeasure: { unit: "kW" } },
    { value: 63.5, measurand: "SoC", unitOfMeasure: { unit: "Percent" } },
  ] }] }, now);
  assert.deepEqual(two, [{ evse: 2, at: at(-1), import_kwh: 1234.567, export_kwh: 12.5, power_kw: 148, soc_pct: 63.5 }]);
  // 1.6: connectorId, string values, unit beside the value; the default measurand is the import register.
  assert.deepEqual(meterReports("MeterValues", { connectorId: 1, meterValue: [{ timestamp: at(-2), sampledValue: [{ value: "500000" }, { value: "40000", measurand: "Power.Active.Export", unit: "W" }] }] }, now),
    [{ evse: 1, at: at(-2), import_kwh: 500, power_kw: -40 }]);
  assert.deepEqual(meterReports("TransactionEvent", { eventType: "Updated", timestamp: NOW, evse: { id: 3, connectorId: 1 }, meterValue: [{ timestamp: NOW, sampledValue: [{ value: 22, measurand: "SoC" }] }] }, now),
    [{ evse: 3, at: NOW, soc_pct: 22 }]);
  assert.deepEqual(meterReports("MeterValues", { evseId: 1, meterValue: [{ timestamp: NOW, sampledValue: [{ value: 9, measurand: "Current.Import", unit: "A" }, { value: 140, measurand: "SoC" }] }] }, now), [], "nothing we use, and a SoC over 100% is ignored");
  assert.deepEqual(meterReports("Heartbeat", {}, now), []);
  // A frame the simulator sends reads back the same.
  const r: MeterReading = { import_kwh: 10.5, export_kwh: 2, power_kw: -30, soc_pct: 70, at: NOW };
  const f = meterFrame(1, r, "x") as [number, string, string, Record<string, unknown>];
  assert.deepEqual(meterReports(f[2], f[3], now), [{ evse: 1, ...r }]);
});

test("readings merge: the newest value of each wins; half-hours and energy over a window", () => {
  assert.deepEqual(mergeReading({ import_kwh: 10, soc_pct: 40, at: at(0) }, { soc_pct: 45, at: at(1) }), { import_kwh: 10, soc_pct: 45, at: at(1) });
  assert.deepEqual(mergeReading({ import_kwh: 12, at: at(5) }, { import_kwh: 10, soc_pct: 40, at: at(1) }), { import_kwh: 12, soc_pct: 40, at: at(5) });
  assert.equal(slotOf("2026-10-29T15:44:10Z"), "2026-10-29T15:30:00Z");

  const log: MeterReading[] = [0, 30, 60, 90, 120].map((m, i) => ({ import_kwh: 1000 + i * 50, export_kwh: 5 + i, at: at(m - 1) }));
  // 15:00–17:00: 1200 − 1000 = 200 kWh in, 4 kWh back.
  assert.deepEqual(measuredBetween(log, Date.parse(at(0)), Date.parse(at(120))), { import_kwh: 200, export_kwh: 4 });
  // No reading near the start, or a meter reset: unknown rather than wrong.
  assert.equal(measuredBetween(log, Date.parse(at(-120)), Date.parse(at(60))), null);
  assert.equal(measuredBetween([{ import_kwh: 500, at: at(-1) }, { import_kwh: 3, at: at(59) }], Date.parse(at(0)), Date.parse(at(60))), null);
  assert.deepEqual(halfHourly(log).map((x) => x.import_kwh), [50, 50, 50, 50]);
  // The depot total only counts when every charger's meter covers it.
  const both = depotMeasured({ a: log, b: log }, ["a", "b"], Date.parse(at(0)), Date.parse(at(60)));
  assert.deepEqual(both, { import_kwh: 200, export_kwh: 4, complete: true, chargers: 2 });
  assert.equal(depotMeasured({ a: log }, ["a", "b"], Date.parse(at(0)), Date.parse(at(60))).complete, false);
});

test("grid events are paid on what the meters measured, never more than committed", () => {
  // Turn-down 16:00–17:00 from 200 kW planned, committing 120 kW.
  const ev = { start_at: at(60), end_at: at(120), direction: "down" as const, baseline_kw: 200, committed_kw: 120 };
  const log = (drawn: number): MeterReading[] => [{ import_kwh: 100, at: at(58) }, { import_kwh: 100 + drawn, at: at(119) }];
  assert.equal(measuredDelivery(ev, { b1: log(110) }, ["b1"]), 90, "drew 110 kWh instead of 200");
  assert.equal(measuredDelivery(ev, { b1: log(20) }, ["b1"]), 120, "capped at the 120 kWh committed");
  assert.equal(measuredDelivery(ev, { b1: log(250) }, ["b1"]), 0, "drew more than planned: nothing delivered");
  assert.equal(measuredDelivery(ev, {}, ["b1"]), null, "no readings: falls back to the plan");
  // Turn-up: drawn above the baseline counts; power given back (V2G) counts against it.
  const up = { ...ev, direction: "up" as const, baseline_kw: 50, committed_kw: 100 };
  assert.equal(measuredDelivery(up, { b1: [{ import_kwh: 100, export_kwh: 0, at: at(58) }, { import_kwh: 230, export_kwh: 10, at: at(119) }] }, ["b1"]), 70);
});

test("the truck's charge as it told the charger, only while it's on the charger and fresh", () => {
  const now = Date.parse(NOW);
  const c = { meter: { soc_pct: 64, power_kw: 140, at: at(-3) } };
  assert.deepEqual(socFromCharger(c, { arrive_at: at(-60), status: "planned" }, now), { soc_pct: 64, at: at(-3), source: "charger", charging: "charging" });
  assert.equal(socFromCharger(c, { arrive_at: at(30), status: "planned" }, now), null, "not here yet: the reading is another truck's");
  assert.equal(socFromCharger({ meter: { soc_pct: 64, at: at(-45) } }, { arrive_at: at(-60), status: "plugged_in" }, now), null, "too old");
  assert.equal(socFromCharger({ meter: { import_kwh: 5, at: at(-1) } }, { arrive_at: at(-60), status: "plugged_in" }, now), null);
});

/** A depot with two chargers, and a truck plugged into Bay 1 since 14:00. */
async function depot(h: Harness, control: object) {
  const vehicles = (await h.api<Vehicle[]>("GET", `/api/fleets/${h.fleetId}/vehicles`)).data.filter((v) => v.active && v.battery_kwh);
  const chargers = [1, 2].map((n) => ({ id: `bay-${n}`, name: `Bay ${n}`, station_id: "CP-A", evse_id: n, max_kw: 150 }));
  const put = await h.api("PUT", `/api/fleets/${h.fleetId}/energy`, { config: { depots: [{ id: "yard", name: "Yard", import_limit_kw: 400, site_load_kw: 50, tariff: { kind: "fixed", standard: 0.2, rates: [] }, chargers, control }] } });
  assert.equal(put.status, 200, JSON.stringify(put.error));
  const v = await h.api<DepotVisit>("POST", `/api/fleets/${h.fleetId}/depot-visits`, { depot_id: "yard", vehicle_id: vehicles[0].id, charger_id: "bay-1", arrive_at: at(-60), depart_at: at(600), soc_start: 20, soc_target: 90 });
  assert.equal(v.status, 201, JSON.stringify(v.error));
  return { visit: v.data, vehicle: vehicles[0] };
}
const plan = async (h: Harness) => (await h.api<Plan>("GET", `/api/fleets/${h.fleetId}/depots/yard/plan`)).data;

test("an operator's system posts meter values: shown on the charger, and the truck's charge used in the plan", async () => {
  const h = await harness(NOW);
  const { visit } = await depot(h, { kind: "webhook", url: "https://depot.example.com/profiles" });
  const posted: Record<string, unknown>[] = [];
  const inner = h.ctx.transport.bind(h.ctx);
  h.ctx.transport = async (req) => {
    if (!req.url.startsWith("https://depot.example.com/")) return inner(req);
    posted.push(JSON.parse(await req.text()) as Record<string, unknown>);
    return new Response(null, { status: 202 });
  };
  await h.api<DepotDispatch>("POST", `/api/fleets/${h.fleetId}/depots/yard/dispatch`);
  const report = String(posted[0].report_url);
  const path = new URL(report).pathname;
  const post = (frame: unknown) => h.api("POST", path, { stationId: "CP-A", event: "message", message: frame });
  // Two readings in Bay 1, half an hour apart; the second carries the truck's charge.
  h.clock.now = new Date(at(5));
  assert.equal((await post([2, "m1", "MeterValues", { evseId: 1, meterValue: [{ timestamp: at(4), sampledValue: [{ value: 800000, measurand: "Energy.Active.Import.Register" }] }] }])).status, 200);
  h.clock.now = new Date(at(35));
  await post([2, "m2", "MeterValues", { evseId: 1, meterValue: [{ timestamp: at(34), sampledValue: [{ value: 870000, measurand: "Energy.Active.Import.Register" }, { value: 140000, measurand: "Power.Active.Import" }, { value: 47, measurand: "SoC" }] }] }]);
  const p = await plan(h);
  assert.deepEqual(p.chargers["bay-1"].meter, { import_kwh: 870, power_kw: 140, soc_pct: 47, at: at(34) });
  assert.equal(p.chargers["bay-2"].meter, undefined);
  assert.deepEqual(p.measured["bay-1"], { import_kwh: 70, export_kwh: 0, since: at(4), to: at(34) });
  const truck = p.visits.find((v) => v.visit.id === visit.id)!;
  assert.equal(truck.visit.soc_start, 47, "the charge the truck reported replaces the typed-in 20%");
  assert.equal(truck.soc_from?.source, "charger");
});

test("simulated chargers' meters follow the plan they took, and report the truck's charge", async () => {
  const h = await harness(NOW);
  const { visit } = await depot(h, { kind: "simulator" });
  const sent = await h.api<DepotDispatch>("POST", `/api/fleets/${h.fleetId}/depots/yard/dispatch`);
  assert.ok(sent.data.ok);
  const before = await plan(h);
  const kw = before.visits.find((v) => v.visit.id === visit.id)!.plan.kw;
  // Overnight, until just after the truck leaves at 01:00.
  h.clock.now = new Date(at(610));
  const p = await plan(h);
  const m = p.chargers["bay-1"].meter!;
  assert.ok(m, "Bay 1 reports its meter");
  // The energy measured equals the plan's power over the night (half-hours of kW).
  const planned = before.slots.reduce((a, s, j) => a + (kw[j] ?? 0) * (s.end - s.start) / 3_600_000, 0);
  assert.ok(planned > 50);
  assert.ok(Math.abs(p.measured["bay-1"].import_kwh - planned) <= 1, `${p.measured["bay-1"].import_kwh} vs ${planned}`);
  assert.ok(m.soc_pct! > 20, "the truck's charge went up");
  assert.equal(p.chargers["bay-2"].meter?.import_kwh, 0, "nothing planned on Bay 2: its meter stays still");
  assert.equal(p.chargers["bay-2"].meter?.soc_pct, undefined);
  // Clearing the simulator forgets the meters too.
  await h.api("POST", `/api/fleets/${h.fleetId}/depots/yard/reset-chargers`);
  assert.deepEqual((await plan(h)).measured, {});
});

test("a grid event at a depot with metered chargers is paid on the measured energy", async () => {
  const h = await harness(NOW);
  const vehicles = (await h.api<Vehicle[]>("GET", `/api/fleets/${h.fleetId}/vehicles`)).data.filter((v) => v.active && v.battery_kwh);
  const put = await h.api("PUT", `/api/fleets/${h.fleetId}/energy`, { config: { depots: [{ id: "yard", name: "Yard", postcode: "NN4 7AB", import_limit_kw: 400, site_load_kw: 50, goal: "cost", tariff: { kind: "tou", standard: 0.24, rates: [{ price: 0.13, start: "00:30", end: "07:30" }] }, chargers: [{ id: "b1", name: "Bay 1", station_id: "CP-A", evse_id: 1, max_kw: 150 }], control: { kind: "simulator" }, flex: { enabled: true, programmes: ["DFS", "DNO"], auto_accept: true, min_price_mwh: 100 } }], flex_provider: { kind: "simulated" } } });
  assert.equal(put.status, 200, JSON.stringify(put.error));
  await h.api("POST", `/api/fleets/${h.fleetId}/depot-visits`, { depot_id: "yard", vehicle_id: vehicles[0].id, charger_id: "b1", arrive_at: at(-30), depart_at: "2026-10-30T06:00:00Z", soc_start: 10, soc_target: 95 });
  // A local network event at 00:30 tonight, accepted; then the plan goes to the chargers.
  const ev = (await h.api<{ id: string; status: string; end_at: string }>("POST", `/api/fleets/${h.fleetId}/flex/simulate`, { depot_id: "yard", kind: "dno" })).data;
  assert.equal(ev.status, "accepted");
  assert.ok((await h.api<DepotDispatch>("POST", `/api/fleets/${h.fleetId}/depots/yard/dispatch`)).data.ok);
  // Just after it ends, the meters' last reading may not be in yet: wait.
  h.clock.now = new Date(Date.parse(ev.end_at) + 60_000);
  await plan(h);
  let list = (await h.api<{ id: string; status: string; reason: string | null; delivered_kwh: number | null }[]>("GET", `/api/fleets/${h.fleetId}/flex/events`)).data;
  assert.equal(list.find((e) => e.id === ev.id)!.status, "accepted");
  h.clock.now = new Date(Date.parse(ev.end_at) + 15 * 60_000);
  await plan(h);
  list = (await h.api<{ id: string; status: string; reason: string | null; delivered_kwh: number | null }[]>("GET", `/api/fleets/${h.fleetId}/flex/events`)).data;
  const done = list.find((e) => e.id === ev.id)!;
  assert.equal(done.status, "delivered");
  assert.match(done.reason ?? "", /measured by the chargers' meters/);
  assert.ok(done.delivered_kwh! > 0, "the charger followed the capped plan");
});
