// Any UK place for the trip planners: towns on the map, postcodes and place names from postcodes.io,
// and lorry routes between points found that way.
import { test } from "node:test";
import assert from "node:assert/strict";
import { asPostcode, bestPlace, findPlace, PlaceNotFound } from "../server/places";
import { routePlace, truckRoute } from "../server/routing";
import { handlePublicMarket, type MarketDeps } from "../server/market";
import { routeQuery } from "../src/app/route";

const NOW = new Date("2026-12-16T10:00:00Z");

/** A fake postcodes.io: a postcode, an outward code and a place search. */
function postcodesIo() {
  const calls: string[] = [];
  const transport = async (req: Request) => {
    const u = new URL(req.url);
    calls.push(u.pathname + u.search);
    if (u.hostname !== "api.postcodes.io") return new Response("no", { status: 500 });
    if (u.pathname === "/postcodes/NN4%207AB" || u.pathname === "/postcodes/NN4 7AB") return Response.json({ status: 200, result: { postcode: "NN4 7AB", latitude: 52.2112, longitude: -0.9211, admin_district: "West Northamptonshire" } });
    if (u.pathname.startsWith("/postcodes/")) return Response.json({ status: 404, error: "Postcode not found" }, { status: 404 });
    if (u.pathname === "/outcodes/DN4") return Response.json({ status: 200, result: { outcode: "DN4", latitude: 53.509, longitude: -1.11, admin_district: ["Doncaster"] } });
    if (u.pathname === "/places") {
      const q = u.searchParams.get("q");
      if (q === "Magna Park") return Response.json({ status: 200, result: [
        { name_1: "Magna Park Road", local_type: "Named Road", latitude: 52.45, longitude: -1.2, county_unitary: null, district_borough: "Harborough" },
        { name_1: "Magna Park", local_type: "Other Settlement", latitude: 52.4618, longitude: -1.2266, county_unitary: "Leicestershire", district_borough: null },
      ] });
      return Response.json({ status: 200, result: null });
    }
    return new Response("{}", { status: 404 });
  };
  return { calls, transport };
}

test("postcodes are recognised and tidied", () => {
  assert.deepEqual(asPostcode("nn47ab"), { full: "NN4 7AB" });
  assert.deepEqual(asPostcode(" NN4  7AB "), { full: "NN4 7AB" });
  assert.deepEqual(asPostcode("ec1a 1bb"), { full: "EC1A 1BB" });
  assert.deepEqual(asPostcode("dn4"), { outward: "DN4" });
  assert.equal(asPostcode("Daventry"), null);
  assert.equal(asPostcode("M6 J15"), null);
});

test("place search prefers the settlement with that exact name, and names its area", () => {
  const r = [
    { name_1: "Ashby Road", local_type: "Named Road", latitude: 52.7, longitude: -1.3 },
    { name_1: "Ashby-de-la-Zouch", local_type: "Town", latitude: 52.746, longitude: -1.476, county_unitary: "Leicestershire" },
    { name_1: "Ashby", local_type: "Village", latitude: 53.5, longitude: -0.6, district_borough: "North Lincolnshire" },
  ];
  assert.deepEqual(bestPlace("ashby", r), { name: "Ashby, North Lincolnshire", lat: 53.5, lon: -0.6, source: "place" });
  assert.equal(bestPlace("Ashby de la", r)!.name, "Ashby-de-la-Zouch, Leicestershire", "no exact name: the town comes before the road");
  assert.equal(bestPlace("x", [{ name_1: "Paris", local_type: "City", latitude: 48.85, longitude: 2.35 }]), null, "not in the UK");
  assert.equal(bestPlace("x", null), null);
});

test("finding a place: towns need no lookup; postcodes, areas and names are looked up once and kept", async () => {
  const io = postcodesIo();
  const d: MarketDeps = { mode: "live", now: () => NOW, transport: io.transport };
  assert.deepEqual(await findPlace(d, "leeds"), { name: "Leeds", lat: 53.832, lon: -1.582, source: "town" });
  assert.equal(io.calls.length, 0);
  assert.deepEqual(await findPlace(d, "nn4 7ab"), { name: "NN4 7AB, West Northamptonshire", lat: 52.2112, lon: -0.9211, source: "postcode" });
  assert.deepEqual(await findPlace(d, "DN4"), { name: "DN4, Doncaster", lat: 53.509, lon: -1.11, source: "outcode" });
  assert.deepEqual(await findPlace(d, "Magna Park"), { name: "Magna Park, Leicestershire", lat: 52.4618, lon: -1.2266, source: "place" });
  const n = io.calls.length;
  await findPlace(d, "NN4 7AB");
  await findPlace(d, "magna park");
  assert.equal(io.calls.length, n, "answered from the cache");
  await assert.rejects(findPlace(d, "ZZ9 9ZZ"), (e: PlaceNotFound) => e.status === 404 && /isn't a postcode/.test(e.message));
  await assert.rejects(findPlace(d, "Nowhereville"), (e: PlaceNotFound) => e.status === 404 && /Try a postcode/.test(e.message));
  await assert.rejects(findPlace(d, " "), (e: PlaceNotFound) => e.status === 400);
  // The public endpoint.
  const ok = await handlePublicMarket(new Request("https://x.test/api/public/place?q=Magna%20Park"), d);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("Cache-Control")!, /max-age=2592000/);
  assert.equal((await ok.json() as { data: { name: string } }).data.name, "Magna Park, Leicestershire");
  const missing = await handlePublicMarket(new Request("https://x.test/api/public/place?q=Nowhereville"), d);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("Cache-Control"), "no-store");
});

test("the demo asks the deployment it runs on; without one it says to choose a town", async () => {
  const asked: string[] = [];
  const d: MarketDeps = { mode: "demo", now: () => NOW, marketUrl: "https://depot.example/", transport: async (req) => { asked.push(req.url); return Response.json({ data: { name: "SK17 9BB, High Peak", lat: 53.25, lon: -1.91, source: "postcode" } }); } };
  assert.equal((await findPlace(d, "SK17 9BB")).name, "SK17 9BB, High Peak");
  assert.deepEqual(asked, ["https://depot.example/api/public/place?q=SK17%209BB"]);
  await assert.rejects(findPlace({ ...d, marketUrl: undefined }, "SK17 9BC"), (e: PlaceNotFound) => e.status === 503 && /choose a town/.test(e.message));
});

test("routes between points: rounded to about 100 m, labelled, checked to be in the UK", async () => {
  assert.deepEqual(routePlace("NN4 7AB, West Northamptonshire", "52.21123,-0.92109"), { name: "NN4 7AB, West Northamptonshire", lat: 52.211, lon: -0.921, point: true });
  assert.equal(routePlace("Paris", "48.85,2.35"), null);
  assert.equal(routePlace("x", "not,a point"), null);
  assert.deepEqual(routePlace("leeds", null), { name: "Leeds", lat: 53.832, lon: -1.582 });
  // The app's query: towns by name, found places as a point with their label.
  const v = { vehicle_type: "TRUCK_WITH_TRAILER" as const, height_cm: 400, width_cm: null, length_cm: 1650, gross_weight_kg: 44000, dangerous_goods: false };
  const q = new URLSearchParams(routeQuery({ name: "NN4 7AB, West Northamptonshire", lat: 52.2112, lon: -0.9211, found: true }, { name: "Leeds", lat: 53.832, lon: -1.582 }, v));
  assert.equal(q.get("from_ll"), "52.211,-0.921");
  assert.equal(q.get("to"), "Leeds");
  assert.equal(q.get("to_ll"), null);

  const calls: { coordinates: unknown; radiuses: unknown }[] = [];
  const d: MarketDeps = {
    mode: "live", now: () => NOW, env: { ORS_API_KEY: "k" },
    transport: async (req) => {
      const b = JSON.parse(await req.text()) as { coordinates: unknown; radiuses: unknown };
      calls.push(b);
      return Response.json({ features: [{ properties: { summary: { distance: 280_000, duration: 4 * 3600 } }, geometry: { coordinates: [[-0.921, 52.211], [-1.2, 53.0], [-1.582, 53.832]] } }] });
    },
  };
  const r = await truckRoute(d, q);
  assert.equal(r.from, "NN4 7AB, West Northamptonshire");
  assert.equal(r.km, 280);
  assert.deepEqual(calls[0].coordinates, [[-0.921, 52.211], [-1.582, 53.832]]);
  assert.deepEqual(calls[0].radiuses, [2000, 5000], "a postcode sits on a road: look closer");
  // A few metres away is the same cached route.
  await truckRoute(d, new URLSearchParams(q.toString().replace("52.211%2C-0.921", "52.2112%2C-0.9208")));
  assert.equal(calls.length, 1);
  await assert.rejects(truckRoute(d, new URLSearchParams("from=A&from_ll=52.211,-0.921&to=B&to_ll=52.211,-0.921")), /different places/);
});
