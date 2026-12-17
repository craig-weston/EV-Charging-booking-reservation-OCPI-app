// The depot planner fills half-hours cheapest first (shared/energy/optimise.ts). These check it
// finds exactly the plan the previous min-cost-flow solver found, on random depots, and that a large
// depot plans in a few milliseconds (the Workers free plan allows 10 ms of CPU per request).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CARBON_WEIGHT, planDepot, type PlanSlot, type PlanVisit } from "../shared/energy/optimise";
import { planDepot as reference } from "./reference/optimise-ssp";

function rng(seed: number) { let x = seed; return () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; }; }

function randomDepot(rnd: () => number) {
  const S = 6 + Math.floor(rnd() * 60), t0 = Date.UTC(2026, 11, 16, 12) + Math.floor(rnd() * 30) * 60e3;
  const headroom = 50 + rnd() * 600;
  const slots: PlanSlot[] = Array.from({ length: S }, (_, j) => ({ start: t0 + j * 1800e3, end: t0 + (j + 1) * 1800e3, price: Math.round((0.1 + rnd() * 0.3) * 100) / 100, carbon: rnd() < 0.2 ? null : Math.round(50 + rnd() * 250), headroomKw: rnd() < 0.15 ? 0 : headroom * (0.5 + rnd()) }));
  const nc = 1 + Math.floor(rnd() * 8);
  const chargers = Array.from({ length: nc }, (_, i) => ({ id: `c${i}`, maxKw: [50, 150, 350][Math.floor(rnd() * 3)] }));
  const visits: PlanVisit[] = Array.from({ length: 1 + Math.floor(rnd() * 14) }, (_, i) => {
    const from = t0 + Math.floor(rnd() * S * 0.6) * 1800e3 + Math.floor(rnd() * 3) * 600e3;
    return { id: `v${i}`, chargerId: rnd() < 0.15 ? null : rnd() < 0.1 ? "gone" : `c${Math.floor(rnd() * nc)}`, from, to: Math.min(t0 + S * 1800e3, from + (1 + rnd() * S * 0.7) * 1800e3), needKwh: rnd() * 600, maxKw: 40 + rnd() * 300 };
  });
  return { slots, chargers, visits };
}

test("cheapest-first finds the same plan as the exact min-cost flow: energy, shortfall and cost", () => {
  const rnd = rng(7);
  for (let c = 0; c < 200; c++) {
    const { slots, chargers, visits } = randomDepot(rnd);
    const goal = (["cost", "balanced", "carbon"] as const)[c % 3];
    const a = reference(slots, visits, chargers, goal), b = planDepot(slots, visits, chargers, goal);
    const w = CARBON_WEIGHT[goal];
    const objective = (p: typeof a) => p.visits.reduce((s, v) => s + v.kw.reduce((t, kw, j) => t + kw * ((slots[j].end - slots[j].start) / 3_600_000) * (slots[j].price + (slots[j].carbon != null ? (w * slots[j].carbon!) / 1000 : 0)), 0), 0);
    const short = (p: typeof a) => p.visits.reduce((s, v) => s + v.shortfallKwh, 0);
    assert.ok(Math.abs(short(a) - short(b)) < 1e-6, `case ${c}: shortfall ${short(a)} vs ${short(b)}`);
    assert.ok(Math.abs(objective(a) - objective(b)) < 1e-6, `case ${c}: objective ${objective(a)} vs ${objective(b)}`);
    // Every limit holds: the site, each charger, each truck, and only while it's there.
    slots.forEach((s, j) => assert.ok(b.totalKw[j] <= s.headroomKw + 1e-6, `case ${c}: over the site limit`));
    for (const ch of chargers) slots.forEach((_, j) => assert.ok(b.visits.filter((_, i) => visits[i].chargerId === ch.id).reduce((s, v) => s + v.kw[j], 0) <= ch.maxKw + 1e-6, `case ${c}: charger over`));
    b.visits.forEach((v, i) => {
      assert.ok(v.deliveredKwh <= visits[i].needKwh + 1e-6);
      v.kw.forEach((kw, j) => { assert.ok(kw <= visits[i].maxKw + 1e-6); if (kw > 1e-6) assert.ok(slots[j].end > visits[i].from && slots[j].start < visits[i].to, `case ${c}: charging outside the stay`); });
    });
  }
});

test("a large depot (80 trucks over three days) plans in a few milliseconds", () => {
  const rnd = rng(1);
  const t0 = Date.UTC(2026, 11, 16, 12), H = 72;
  const slots: PlanSlot[] = Array.from({ length: H * 2 }, (_, j) => { const h = (12 + j / 2) % 24; return { start: t0 + j * 1800e3, end: t0 + (j + 1) * 1800e3, price: h >= 16 && h < 19 ? 0.4 : h < 7 ? 0.12 : 0.25 + rnd() * 0.05, carbon: 100 + Math.round(rnd() * 150), headroomKw: 80 * 60 }; });
  const chargers = Array.from({ length: 80 }, (_, i) => ({ id: `c${i}`, maxKw: 150 }));
  const visits: PlanVisit[] = [];
  for (let i = 0; i < 80; i++) {
    for (let start = t0 + Math.floor(rnd() * 12) * 1800e3; start < t0 + (H - 4) * 3600e3;) {
      const stay = (6 + rnd() * 8) * 3600e3;
      visits.push({ id: `v${visits.length}`, chargerId: `c${i}`, from: start, to: Math.min(start + stay, t0 + H * 3600e3), needKwh: 150 + rnd() * 350, maxKw: 150 });
      start += stay + (8 + rnd() * 8) * 3600e3;
    }
  }
  assert.ok(visits.length > 250);
  for (let i = 0; i < 3; i++) planDepot(slots, visits, chargers, "balanced"); // warm up
  const times: number[] = [];
  let plan = planDepot(slots, visits, chargers, "balanced");
  for (let i = 0; i < 9; i++) { const t = performance.now(); plan = planDepot(slots, visits, chargers, "balanced"); times.push(performance.now() - t); }
  times.sort((a, b) => a - b);
  assert.ok(plan.visits.every((v) => v.shortfallKwh === 0), "every truck ready");
  // Generous for shared CI machines; it's about 4 ms on a laptop (the old solver took ~1.8 s).
  assert.ok(times[4] < 60, `median ${times[4].toFixed(1)} ms`);
});
