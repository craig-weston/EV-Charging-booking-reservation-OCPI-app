// Depot charging planner. Every truck at a depot needs a certain amount of energy between arriving
// and leaving; the site can only import so much at once; electricity costs (and emits) different
// amounts each half-hour. This is a transportation problem, solved exactly as a minimum-cost flow:
//
//   source → truck (energy needed) → charger × half-hour (charger power) → half-hour (site headroom) → sink
//
// Maximum flow first means every truck gets its energy whenever that's physically possible (the
// departure guarantee); among those plans, the cheapest (cost + carbon weight) is chosen. Trucks
// that can't be filled in time are flagged with their shortfall.
//
// The price of a kWh depends only on the half-hour, not on which truck takes it. So the half-hours'
// loads form a polymatroid, and filling half-hours cheapest first, each as full as the flow allows
// (rerouting earlier trucks when that frees room, never lowering an earlier half-hour's load), gives
// the exact cheapest maximum flow. Each step only searches back from one half-hour, which keeps
// large depots (dozens of trucks over three days) inside the Workers free plan's CPU allowance.

import { HALF_HOUR, floorHalfHour } from "./carbon";

export interface PlanSlot {
  start: number; // ms
  end: number;
  /** £/kWh. */
  price: number;
  /** g CO2/kWh, if known. */
  carbon: number | null;
  /** kW available for charging (import limit − other site load). */
  headroomKw: number;
}

export interface PlanVisit {
  id: string;
  chargerId: string | null;
  /** Earliest the truck can charge (arrival, or now). */
  from: number;
  /** Departure. */
  to: number;
  /** kWh needed from the grid (battery energy ÷ charging efficiency). */
  needKwh: number;
  /** Fastest the truck can charge on its charger, kW. */
  maxKw: number;
}

export interface ChargerCap { id: string; maxKw: number }

export interface VisitPlan {
  id: string;
  /** kW per slot index (same order as slots). */
  kw: number[];
  deliveredKwh: number;
  shortfallKwh: number;
  cost: number;
  kg: number;
  /** End of the last slot with any charging, or null. */
  readyAt: number | null;
}

export interface DepotPlan {
  /** Vehicle-to-grid pilot results, when the depot runs one. */
  v2g?: import("./v2g").V2gResult | null;
  slots: PlanSlot[];
  visits: VisitPlan[];
  totalKw: number[];
  cost: number;
  kg: number;
  peakKw: number;
  /** Same trucks charged the moment they arrive (still within the site limit). */
  baseline: { cost: number; kg: number; peakKw: number; shortfallKwh: number };
}

/** £ per kg CO2 used to trade carbon against cost for each goal. */
export const CARBON_WEIGHT = { cost: 0, balanced: 0.1, carbon: 2 } as const;

export function buildSlots(from: number, to: number, priceAt: (t: number) => number, carbonAt: (t: number) => number | null, headroomKw: number): PlanSlot[] {
  const out: PlanSlot[] = [];
  for (let s = floorHalfHour(from); s < to; s += HALF_HOUR) {
    const start = Math.max(s, from), end = Math.min(s + HALF_HOUR, to);
    if (end <= start) continue;
    const mid = (start + end) / 2;
    out.push({ start, end, price: priceAt(mid), carbon: carbonAt(mid), headroomKw: Math.max(0, headroomKw) });
  }
  return out;
}

// --- the flow network, filled cheapest half-hour first ----------------------------------------------

interface Edge { to: number; rev: number; cap: number }
/** Scratch arrays for the searches, made once per plan. */
interface Work { seen: Int32Array; dead: Uint8Array; prevNode: Int32Array; prevEdge: Int32Array; queue: Int32Array; stamp: number }
const EPS = 1e-9;
class Graph {
  g: Edge[][];
  constructor(n: number) { this.g = Array.from({ length: n }, () => []); }
  add(u: number, v: number, cap: number): [number, number] {
    this.g[u].push({ to: v, rev: this.g[v].length, cap });
    this.g[v].push({ to: u, rev: this.g[u].length - 1, cap: 0 });
    return [u, this.g[u].length - 1];
  }
  /** Pushes as much as possible from `src` into `last` → sink (edge `out`), searching backwards
   *  from `last`. Earlier half-hours keep their loads: flow through them is only ever rerouted.
   *
   *  What can be reached from the source only ever shrinks (augmenting adds edges back towards the
   *  source along the path, into nodes it could already reach). So nodes a failed search visited
   *  can never reach it again: they're marked `dead` and skipped from then on, which keeps the
   *  whole run close to one pass over the network. */
  fill(src: number, last: number, out: Edge, w: Work): void {
    const { seen, dead, prevNode, prevEdge, queue } = w;
    for (let guard = 0; guard < 100_000 && out.cap > EPS; guard++) {
      if (dead[last]) return;
      const mark = ++w.stamp;
      let head = 0, tail = 0, found = false;
      queue[tail++] = last; seen[last] = mark;
      while (head < tail && !found) {
        const u = queue[head++];
        const eu = this.g[u];
        for (let i = 0; i < eu.length; i++) {
          const p = eu[i].to;
          if (seen[p] === mark || dead[p]) continue;
          const back = this.g[p][eu[i].rev]; // the edge p → u
          if (back.cap <= EPS) continue;
          seen[p] = mark; prevNode[p] = u; prevEdge[p] = eu[i].rev;
          if (p === src) { found = true; break; }
          queue[tail++] = p;
        }
      }
      if (!found) { for (let k = 0; k < tail; k++) dead[queue[k]] = 1; return; }
      let f = out.cap;
      for (let v = src; v !== last; v = prevNode[v]) f = Math.min(f, this.g[v][prevEdge[v]].cap);
      if (!(f > EPS)) return;
      for (let v = src; v !== last; v = prevNode[v]) {
        const e = this.g[v][prevEdge[v]];
        e.cap -= f; this.g[e.to][e.rev].cap += f;
      }
      out.cap -= f;
    }
  }
}

export function planDepot(slots: PlanSlot[], visits: PlanVisit[], chargers: ChargerCap[], goal: keyof typeof CARBON_WEIGHT): DepotPlan {
  const S = slots.length, w = CARBON_WEIGHT[goal];
  const hours = slots.map((s) => (s.end - s.start) / 3_600_000);
  // Charger keys: real chargers, plus one virtual charger per unassigned truck.
  const chargerKeys = new Map<string, number>(); // key → max kW
  for (const c of chargers) chargerKeys.set(c.id, c.maxKw);
  for (const v of visits) if (!v.chargerId || !chargerKeys.has(v.chargerId)) chargerKeys.set(`v:${v.id}`, v.maxKw);
  const real = new Set(chargers.map((c) => c.id));
  const keyOf = (v: PlanVisit) => (v.chargerId && real.has(v.chargerId) ? v.chargerId : `v:${v.id}`);
  const ckeys = [...chargerKeys.keys()];
  const cIndex = new Map(ckeys.map((k, i) => [k, i]));

  // Nodes: source, trucks, half-hours, sink, then a node per charger half-hour that two or more
  // trucks share (otherwise the charger's limit goes straight onto the truck's own edge).
  const SRC = 0, V0 = 1, SL0 = V0 + visits.length, SNK = SL0 + S;
  const unitCost = (j: number) => slots[j].price + (slots[j].carbon != null ? (w * slots[j].carbon!) / 1000 : 0) + j * 1e-7; // tiny: earlier wins ties
  const spans = visits.map((v) => {
    let a = 0, b = S;
    while (a < S && slots[a].end <= v.from) a++;
    while (b > a && slots[b - 1].start >= v.to) b--;
    return [a, b] as const;
  });
  const sharers = new Map<number, number>(); // charger × half-hour → trucks using it
  visits.forEach((v, i) => { const ci = cIndex.get(keyOf(v))!; for (let j = spans[i][0]; j < spans[i][1]; j++) sharers.set(ci * S + j, (sharers.get(ci * S + j) ?? 0) + 1); });
  const shared = new Map<number, number>(); // charger × half-hour → its node
  let nodes = SNK + 1;
  for (const [k, n] of sharers) if (n > 1) shared.set(k, nodes++);
  const G = new Graph(nodes);
  const visitEdges: { v: number; j: number; edge: [number, number] }[] = [];
  visits.forEach((v, i) => {
    G.add(SRC, V0 + i, Math.max(0, v.needKwh));
    const ci = cIndex.get(keyOf(v))!;
    const cmax = chargerKeys.get(keyOf(v))!;
    for (let j = spans[i][0]; j < spans[i][1]; j++) {
      const ov = Math.max(0, Math.min(v.to, slots[j].end) - Math.max(v.from, slots[j].start)) / 3_600_000;
      if (ov <= 0) continue;
      const via = shared.get(ci * S + j);
      visitEdges.push({ v: i, j, edge: via != null ? G.add(V0 + i, via, v.maxKw * ov) : G.add(V0 + i, SL0 + j, Math.min(v.maxKw * ov, cmax * hours[j])) });
    }
  });
  for (const [k, node] of shared) G.add(node, SL0 + (k % S), chargerKeys.get(ckeys[Math.floor(k / S)])! * hours[k % S]);
  // Half-hours open cheapest first; each is filled as far as the trucks allow before the next opens.
  const sinkEdges = slots.map((_, j) => { const [u, i] = G.add(SL0 + j, SNK, 0); return G.g[u][i]; });
  const order = slots.map((_, j) => j).sort((a, b) => unitCost(a) - unitCost(b));
  const work: Work = { seen: new Int32Array(nodes), dead: new Uint8Array(nodes), prevNode: new Int32Array(nodes), prevEdge: new Int32Array(nodes), queue: new Int32Array(nodes), stamp: 0 };
  for (const j of order) {
    const cap = slots[j].headroomKw * hours[j];
    if (!(cap > EPS)) continue;
    sinkEdges[j].cap = cap;
    G.fill(SRC, SL0 + j, sinkEdges[j], work);
  }

  const out: VisitPlan[] = visits.map((v) => ({ id: v.id, kw: new Array<number>(S).fill(0), deliveredKwh: 0, shortfallKwh: 0, cost: 0, kg: 0, readyAt: null }));
  for (const { v, j, edge } of visitEdges) {
    const e = G.g[edge[0]][edge[1]];
    const flow = G.g[e.to][e.rev].cap; // reverse residual = flow sent
    if (flow <= 1e-6) continue;
    const p = out[v];
    p.kw[j] += flow / hours[j];
    p.deliveredKwh += flow;
    p.cost += flow * slots[j].price;
    p.kg += slots[j].carbon != null ? (flow * slots[j].carbon!) / 1000 : 0;
    p.readyAt = Math.max(p.readyAt ?? 0, slots[j].end);
  }
  visits.forEach((v, i) => { out[i].shortfallKwh = Math.max(0, v.needKwh - out[i].deliveredKwh); if (out[i].shortfallKwh < 0.05) out[i].shortfallKwh = 0; });
  const totalKw = slots.map((_, j) => out.reduce((a, p) => a + p.kw[j], 0));
  return {
    slots, visits: out, totalKw,
    cost: out.reduce((a, p) => a + p.cost, 0),
    kg: out.reduce((a, p) => a + p.kg, 0),
    peakKw: Math.max(0, ...totalKw),
    baseline: baselinePlan(slots, visits, chargers, keyOf),
  };
}

/** What plugging in on arrival would cost: on the real prices and the site's own limits, with no
 *  grid-flexibility events (a depot that just plugs in doesn't take part in them). */
export function plugInOnArrival(slots: PlanSlot[], visits: PlanVisit[], chargers: ChargerCap[]): DepotPlan["baseline"] {
  return baselinePlan(slots, visits, chargers, (v) => (v.chargerId && chargers.some((c) => c.id === v.chargerId) ? v.chargerId : `v:${v.id}`));
}

/** Plug in and charge at full power straight away, first come first served, within the limits. */
function baselinePlan(slots: PlanSlot[], visits: PlanVisit[], chargers: ChargerCap[], keyOf: (v: PlanVisit) => string) {
  const used = slots.map(() => 0);
  const chargerUsed = new Map<string, number[]>();
  const cmax = new Map(chargers.map((c) => [c.id, c.maxKw]));
  let cost = 0, kg = 0, short = 0;
  for (const v of [...visits].sort((a, b) => a.from - b.from)) {
    let need = v.needKwh;
    const k = keyOf(v);
    if (!chargerUsed.has(k)) chargerUsed.set(k, slots.map(() => 0));
    const cu = chargerUsed.get(k)!;
    for (let j = 0; j < slots.length && need > 1e-6; j++) {
      const ov = Math.max(0, Math.min(v.to, slots[j].end) - Math.max(v.from, slots[j].start)) / 3_600_000;
      if (ov <= 0) continue;
      const h = (slots[j].end - slots[j].start) / 3_600_000;
      const kw = Math.min(v.maxKw, (cmax.get(k) ?? v.maxKw) - cu[j], slots[j].headroomKw - used[j]);
      if (kw <= 0) continue;
      const e = Math.min(need, kw * ov);
      need -= e; used[j] += e / h; cu[j] += e / h;
      cost += e * slots[j].price; kg += slots[j].carbon != null ? (e * slots[j].carbon!) / 1000 : 0;
    }
    short += Math.max(0, need);
  }
  return { cost, kg, peakKw: Math.max(0, ...used), shortfallKwh: short };
}

/** Merge a per-slot kW series into OCPP schedule periods (seconds from start, watts). */
export function schedulePeriods(slots: PlanSlot[], kw: number[], start: number): { startPeriod: number; limit: number }[] {
  const out: { startPeriod: number; limit: number }[] = [];
  slots.forEach((s, j) => {
    const limit = Math.round((kw[j] ?? 0) * 1000 / 100) * 100; // 0.1 kW steps
    const startPeriod = Math.max(0, Math.round((s.start - start) / 1000));
    if (!out.length || out[out.length - 1].limit !== limit) out.push({ startPeriod, limit });
  });
  return out;
}
