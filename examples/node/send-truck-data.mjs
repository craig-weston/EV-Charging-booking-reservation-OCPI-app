// Send trips and battery levels from your FMS, so the depot plan charges each truck in time.
// Node 18+, nothing to install. Run the sandbox first: npm run sandbox
import { createHash } from "node:crypto";

const API = process.env.DEPOTCHARGE_URL ?? "http://localhost:8787/api";
const KEY = process.env.DEPOTCHARGE_KEY ?? "fck_sandbox-only-key-never-use-for-real-0000000";
const DEPOT = process.env.DEPOT ?? "yard";

async function call(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${res.status}: ${json.error.message}`);
  return json.data;
}

// Your trip number, turned into the same UUID every time. Sending a trip again then updates it,
// so there's nothing to store and nothing is ever added twice.
function uuidFor(tripNumber) {
  const h = createHash("sha256").update(`my-fms:${tripNumber}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const { fleet } = await call("GET", "/key");
const hours = (n) => new Date(Date.now() + n * 3600_000).toISOString();

// What your FMS knows: which truck is back at the depot, and when it leaves again.
const trips = [
  { number: "T-1001", plate: "KX25 HGV", back: hours(2), leaves: hours(12), arrivesWith: 25, needs: 90 },
  { number: "T-1002", plate: "YD74 ZRO", back: hours(3), leaves: hours(11), arrivesWith: 40, needs: 80 },
];
for (const t of trips) {
  await call("PUT", `/fleets/${fleet.id}/depot-visits/${uuidFor(t.number)}`, {
    depot_id: DEPOT, plate: t.plate, charger_id: null, arrive_at: t.back, depart_at: t.leaves, soc_start: t.arrivesWith, soc_target: t.needs,
  });
  console.log(`Trip ${t.number}: ${t.plate} sent`);
}

// Battery levels, from any telematics system.
const r = await call("POST", `/fleets/${fleet.id}/telemetry`, { readings: [{ plate: "KX25 HGV", soc_pct: 31.5, range_km: 140 }, { plate: "YD74 ZRO", soc_pct: 44 }] });
console.log(`Battery readings accepted: ${r.accepted}, rejected: ${r.rejected.length}`);
