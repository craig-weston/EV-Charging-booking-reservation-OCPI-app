// Switch planner: cost of ownership, depot power, range and payload, checked against hand calculations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CLASS_IDS, breakEven, checks, cleanPlan, costPlan, defaultsFor, depotPlan, loadPlan, networkOperatorMessage, planCsv, planToParams, publicShare, rangePlan, whatIfs, withTruck, cashStory, dayLegs, nightAt, withOldTruck } from "../shared/switchplan";

const near = (a: number, b: number, tol = 0.5, msg?: string) => assert.ok(Math.abs(a - b) <= tol, msg ?? `${a} is not within ${tol} of ${b}`);
const base = defaultsFor("artic44");

test("cost: every line matches a hand calculation", () => {
  const c = costPlan({ ...base, public_pct: 0 });
  const miles = 200 * 250 * 5; // 250,000
  assert.equal(c.miles, miles);
  near(c.diesel.vehicle, 65_000);
  near(c.diesel.finance, ((100_000 + 35_000) / 2) * 0.07 * 5);
  near(c.diesel.energy, (miles / 8.3) * 4.54609 * 1.525);
  near(c.diesel.maintenance, 36_500);
  near(c.diesel.tax, 3_100);
  assert.equal(c.grant, 81_000, "40% of £221,000 is £88,400, so the cap applies");
  near(c.electric.vehicle, 221_000 - 81_000 - 55_250);
  near(c.electric.energy, (miles * 1.93 * 0.245) / 0.9);
  near(c.electric.maintenance, 25_500);
  assert.equal(c.electric.tax, 0);
  const kit = 46_000 + 10_000;
  near(c.electric.charging, kit * 0.5 + ((kit + kit / 2) / 2) * 0.07 * 5);
  const parts = (s: typeof c.electric) => s.vehicle + s.finance + s.energy + s.maintenance + s.tax + s.charging + s.extra_trips;
  near(parts(c.electric), c.electric.total, 1e-6);
  near(parts(c.diesel), c.diesel.total, 1e-6);
  near(c.saving, c.diesel.total - c.electric.total, 1e-6);
  near(c.upfront_extra, (140_000 - 100_000) * 5 + 230_000 + 50_000);
});

test("grants: 40% below the cap, and the depot grant never covers the grid", () => {
  assert.equal(costPlan({ ...defaultsFor("rigid18"), electric_price: 80_000 }).grant, 32_000);
  const without = costPlan(base), withGrant = costPlan({ ...base, depot_grant: true });
  assert.equal(withGrant.charger_grant, 138_000);
  near(without.upfront_extra - withGrant.upfront_extra, 138_000);
  assert.equal(costPlan({ ...base, depot_grant: true, trucks: 60 }).charger_grant, 1_000_000, "capped at £1m");
  assert.equal(costPlan({ ...base, depot_grant: true, charger_cost: 0 }).charger_grant, 0);
});

test("range: shortfall sets the public share unless the fleet gives its own", () => {
  const r = rangePlan(base);
  near(r.miles, (600 * 0.85) / 1.93, 0.01);
  near(r.winter_miles, r.miles * 0.8, 0.01);
  assert.equal(r.short, 0);
  const long = { ...base, miles_per_day: 400 };
  near(publicShare(long), 1 - r.miles / 400, 1e-9);
  assert.equal(publicShare({ ...long, public_pct: 10 }), 0.1);
  near(rangePlan(long).topup_kwh, (400 - r.miles) * 1.93, 1e-6);
});

test("payload: extra trips only cost money when loads are weight-limited", () => {
  const l = loadPlan(base);
  assert.equal(l.lost_kg, 3_345);
  near(l.lost_pct, 11.8, 0.05);
  near(l.extra_trips_pct, 13.37, 0.05);
  assert.equal(costPlan(base).electric.extra_trips, 0);
  assert.ok(costPlan({ ...base, weight_limited: true }).electric.extra_trips > 30_000);
});

test("break-even values really do break even", () => {
  for (const k of ["diesel_ppl", "depot_ppkwh", "electric_price"] as const) {
    const v = breakEven(base, k);
    assert.ok(v !== null, k);
    near(costPlan({ ...base, [k]: v! }).saving, 0, 1, k);
  }
  assert.equal(breakEven({ ...base, miles_per_day: 1, days_per_year: 1 }, "depot_ppkwh"), null, "no electricity price can rescue a parked truck");
});

test("depot: sharing power needs far less than flat out", () => {
  const i = { ...base, trucks: 10, charger_kw: 150, arrive: 20, leave: 6, spare_kw: 500 };
  const d = depotPlan(i);
  assert.equal(d.hours, 10);
  assert.equal(d.flat_out_kw, 1500);
  near(d.kwh_each, (200 * 1.93) / 0.9, 1e-6);
  near(d.shared_kw, (10 * 200 * 1.93) / 0.9 / 10, 1e-6);
  assert.equal(d.fits, "shared");
  assert.equal(depotPlan({ ...i, spare_kw: 1500 }).fits, "flat_out");
  const small = depotPlan({ ...i, spare_kw: 100 });
  assert.equal(small.fits, "no");
  assert.equal(small.trucks_now, 2);
  near(small.battery_kwh, d.kwh_all - 1000, 1e-6);
  assert.equal(depotPlan({ ...i, charger_kw: 22, spare_kw: 5000 }).charger_ok, false);
  assert.equal(depotPlan({ ...i, charger_kw: 22, spare_kw: 5000 }).fits, "no");
  assert.equal(depotPlan({ ...i, arrive: 6, leave: 6 }).hours, 24);
});

test("shared links round-trip, and bad values are fixed", () => {
  const i = { ...defaultsFor("rigid26"), trucks: 12, miles_per_day: 140, public_pct: 0, truck_grant: false, weight_limited: true };
  assert.deepEqual(cleanPlan(planToParams(i)), i);
  assert.deepEqual(planToParams(base), { truck: "artic44" });
  const bad = cleanPlan({ truck: "spaceship", trucks: "-4", years: "99", mpg: "abc", depot_ppkwh: Infinity, battery_kwh: "", miles_per_day: 0 });
  assert.equal(bad.truck, "artic44");
  assert.equal(bad.trucks, 1);
  assert.equal(bad.years, 12);
  assert.equal(bad.mpg, 8.3);
  assert.equal(bad.depot_ppkwh, 24.5);
  assert.equal(bad.battery_kwh, 600);
  assert.equal(bad.miles_per_day, 1);
  for (const x of [null, undefined, 3, "x", []]) assert.deepEqual(cleanPlan(x), base);
});

test("every truck gives finite numbers, and changing truck keeps the operation", () => {
  for (const c of CLASS_IDS) {
    const i = defaultsFor(c), p = costPlan(i);
    for (const v of [p.saving, p.electric.total, p.diesel.total, p.co2_saved_kg, depotPlan(i).shared_kw]) assert.ok(Number.isFinite(v), c);
    assert.ok(p.co2_saved_kg > 0);
    assert.equal(checks(i).length, 5);
    assert.ok(whatIfs(i).every((w) => Number.isFinite(w.saving)));
  }
  const m = withTruck({ ...base, trucks: 9, miles_per_day: 123, depot_ppkwh: 18 }, "rigid18");
  assert.deepEqual([m.trucks, m.miles_per_day, m.depot_ppkwh, m.electric_price], [9, 123, 18, 160_000]);
});

test("checks and the message to the network operator carry the numbers", () => {
  const i = { ...base, trucks: 10, spare_kw: 0, lease_years: 3, weight_limited: true, miles_per_day: 400 };
  const s = Object.fromEntries(checks(i).map((c) => [c.id, c.state]));
  assert.deepEqual([s.power, s.range, s.load, s.lease], ["bad", "bad", "bad", "bad"]);
  const msg = networkOperatorMessage(i);
  assert.match(msg, /10 x 150 kW/);
  assert.match(msg, /18:00 to 06:00/);
  const csv = planCsv(i);
  assert.match(csv, /Electric saving per truck/);
  assert.ok(!/NaN|Infinity|undefined/.test(csv + msg));
});

test("the animated scenes end on the planner's own totals", () => {
  for (const c of CLASS_IDS) for (const x of [{}, { trucks: 10, depot_grant: true }, { years: 12, charger_life: 5 }, { old_truck: true, diesel_price: 20_000 }]) {
    const i = { ...defaultsFor(c), ...x }, p = costPlan(i), s = cashStory(i);
    assert.ok(Math.abs(s.end.diesel - s.end.electric - p.saving) < 1e-6);
    // Money out before the sale, less what comes back, is the total.
    const last = s.at(i.years), kit = (i.charger_cost * i.trucks - p.charger_grant + i.grid_cost) / i.trucks;
    const back = i.electric_price * i.electric_resale_pct / 100 + kit * (1 - Math.min(1, i.years / i.charger_life));
    assert.ok(Math.abs(last.electric - back - p.electric.total) < 1e-6);
    assert.ok(Math.abs(last.diesel - i.diesel_price * i.diesel_resale_pct / 100 - p.diesel.total) < 1e-6);
    if (s.crosses) { const m = s.at(s.crosses); assert.ok(Math.abs(m.diesel - m.electric) < 1e-6); }
  }
  const first = cashStory({ ...base, trucks: 10 }).at(0);
  assert.equal(Math.round((first.electric - first.diesel) * 10), 910_000); // the page's "extra money up front"
});

test("the night and the day scenes deliver exactly the energy planned", () => {
  const i = { ...base, trucks: 10 }, d = depotPlan(i);
  assert.equal(nightAt(i, "flat_out", 0).kw, 1500);
  assert.equal(nightAt(i, "flat_out", d.flat_out_hours + 0.01).kw, 0);
  assert.ok(Math.abs(nightAt(i, "shared", 1).kw - d.shared_kw) < 1e-6);
  assert.ok(Math.abs(nightAt(i, "shared", d.hours).level - 1) < 1e-9);
  assert.ok(nightAt({ ...i, charger_kw: 7 }, "flat_out", 24).level < 1);
  assert.equal(dayLegs(i, false).length, 1);
  for (const miles of [1, 200, 260, 400, 800]) for (const w of [false, true]) {
    const legs = dayLegs({ ...i, miles_per_day: miles }, w), r = rangePlan({ ...i, miles_per_day: miles });
    assert.ok(Math.abs(legs.reduce((n, l) => n + l.miles, 0) - miles) < 1e-6);
    assert.ok(legs.every((l) => l.from <= 1 + 1e-9 && l.to >= 0.15 - 1e-9));
    assert.ok(Math.abs(legs.filter((l) => l.kind === "charge").reduce((n, l) => n + l.kwh, 0) - (w ? r.winter_topup_kwh : r.topup_kwh)) < 1e-6);
  }
});

test("comparing with the truck you have now", () => {
  const old = withOldTruck(base, true);
  assert.equal(old.diesel_price, 35_000);
  assert.equal(withTruck(old, "rigid18").diesel_price, 28_000);
  assert.deepEqual(withOldTruck(old, false), base);
  assert.deepEqual(cleanPlan(planToParams(old)), old);
  assert.ok(costPlan(old).saving < costPlan(base).saving);
});
