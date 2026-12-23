// Find a charging bay for a truck and book it. Node 18+, nothing to install.
//
//   npm run sandbox                       (in one terminal)
//   node examples/node/book-a-bay.mjs     (in another)
//
// For a real fleet, set DEPOTCHARGE_URL (https://your-deployment/api), DEPOTCHARGE_KEY and TRUCK.
const API = process.env.DEPOTCHARGE_URL ?? "http://localhost:8787/api";
const KEY = process.env.DEPOTCHARGE_KEY ?? "fck_sandbox-only-key-never-use-for-real-0000000";
const TRUCK = process.env.TRUCK ?? "PN74 EVH";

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

// 1. Which fleet is this key for?
const { fleet } = await call("GET", "/key");
console.log(`Connected to ${fleet.name}`);

// 2. Bays this truck fits, near Daventry, tomorrow at 13:00 UTC, for 45 minutes.
const at = new Date(Date.now() + 24 * 3600_000);
at.setUTCHours(13, 0, 0, 0);
const query = new URLSearchParams({ plate: TRUCK, at: at.toISOString(), minutes: "45", lat: "52.35", lon: "-1.17", radius_km: "150" });
const { options } = await call("GET", `/fleets/${fleet.id}/slots?${query}`);
if (!options.length) throw new Error("No bays found. Try a wider radius or another time");
for (const o of options.slice(0, 3)) {
  const price = o.price?.estimated_total == null ? "price not given" : `about ${o.price.currency} ${o.price.estimated_total.toFixed(2)}`;
  console.log(`  ${o.site.name}, ${o.site.distance_km} km, ${o.start_at}, ${o.power_kw} kW, ${price}`);
}

// 3. Book the first one: `book` is the whole request.
let booking = await call("POST", `/fleets/${fleet.id}/bookings`, options[0].book);

// 4. The operator answers within seconds. (With a webhook you'd be told instead of asking.)
for (let i = 0; booking.reservation_status === "PENDING" && i < 20; i++) {
  await new Promise((r) => setTimeout(r, 500));
  booking = await call("GET", `/fleets/${fleet.id}/bookings/${booking.id}`);
}
console.log(`Booking ${booking.authorization_reference}: ${booking.reservation_status}`);
if (booking.reservation_status !== "RESERVED") process.exitCode = 1;
