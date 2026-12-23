// What other people's systems build against: the sandbox, the examples and the API description
// (public/openapi.json). Real HTTP, so the documents can't drift from what the API does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { SANDBOX_KEY, SANDBOX_READ_KEY, SANDBOX_WEBHOOK_SECRET, startSandbox } from "../scripts/sandbox";
import type { BayOption } from "../shared/booking/find";
import type { BookingRow } from "../shared/model";

type Schema = { type?: string | string[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema; enum?: unknown[]; $ref?: string; anyOf?: Schema[] };
interface Operation { operationId: string; parameters?: { $ref?: string; name: string; in: string }[]; requestBody?: unknown; responses: Record<string, { $ref?: string; content?: Record<string, { schema: Schema }> }> }
const spec = JSON.parse(readFileSync(new URL("../public/openapi.json", import.meta.url), "utf8")) as { paths: Record<string, Record<string, Operation>>; components: { schemas: Record<string, Schema>; responses: Record<string, { content: Record<string, { schema: Schema }> }> } };

function check(value: unknown, s: Schema, at: string): void {
  if (s.$ref) return check(value, spec.components.schemas[s.$ref.split("/").pop()!], at);
  if (s.anyOf) {
    const fails = s.anyOf.map((x) => { try { check(value, x, at); return null; } catch (e) { return e; } });
    if (fails.every(Boolean)) throw fails[0];
    return;
  }
  const kind = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  const types = s.type === undefined ? [] : [s.type].flat();
  assert.ok(!types.length || types.includes(kind) || (types.includes("integer") && Number.isInteger(value)), `${at} is ${kind}, the description says ${types.join(" or ")}`);
  if (s.enum) assert.ok(s.enum.includes(value), `${at}: ${String(value)} isn't in the description`);
  if (kind === "object") {
    const o = value as Record<string, unknown>;
    for (const k of s.required ?? []) assert.ok(k in o, `${at}.${k} is missing`);
    for (const [k, x] of Object.entries(s.properties ?? {})) if (o[k] !== undefined) check(o[k], x, `${at}.${k}`);
  }
  if (kind === "array" && s.items) (value as unknown[]).forEach((x, i) => check(x, s.items!, `${at}[${i}]`));
}

/** Calls the sandbox and checks the answer against the description of that operation. */
function client(url: string, key = SANDBOX_KEY, used = new Set<string>()) {
  return async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T; error?: { message: string; code?: string } }> => {
    const res = await fetch(`${url}/api${path}`, { method, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = (await res.json()) as { data: T; error?: { message: string } };
    const real = path.split("?")[0].split("/");
    const template = Object.keys(spec.paths).find((t) => { const p = t.split("/"); return p.length === real.length && p.every((x, i) => x.startsWith("{") || x === real[i]) && spec.paths[t][method.toLowerCase()]; });
    assert.ok(template, `${method} ${path} isn't described`);
    const op = spec.paths[template][method.toLowerCase()];
    used.add(op.operationId);
    const described = op.responses[String(res.status)];
    assert.ok(described, `${op.operationId} answered ${res.status}, which isn't described: ${JSON.stringify(json)}`);
    const content = described.$ref ? spec.components.responses[described.$ref.split("/").pop()!].content : described.content!;
    check(json, content["application/json"].schema, op.operationId);
    return { status: res.status, ...json };
  };
}

test("the API does what its description says, for every operation", async () => {
  const s = await startSandbox({ port: 0, quiet: true });
  try {
    const used = new Set<string>();
    const api = client(s.url, SANDBOX_KEY, used);
    const F = `/fleets/${s.fleetId}`;
    const key = await api<{ fleet: { id: string }; access: string }>("GET", "/key");
    assert.deepEqual([key.data.fleet.id, key.data.access], [s.fleetId, "book"]);

    const at = new Date(Date.now() + 26 * 3_600_000);
    at.setUTCHours(13, 0, 0, 0);
    const near = await api<{ options: BayOption[] }>("GET", `${F}/slots?plate=pn74evh&at=${at.toISOString()}&minutes=50&lat=52.35&lon=-1.17&radius_km=150&limit=3`);
    assert.ok(near.data.options.length > 1 && near.data.options.length <= 3);
    const km = near.data.options.map((o) => o.site.distance_km!);
    assert.deepEqual(km, [...km].sort((a, b) => a - b), "nearest first");
    for (const o of near.data.options) {
      assert.ok(km.every((d) => d <= 150) && Math.abs(o.shift_minutes) <= 120);
      assert.ok(Date.parse(o.end_at) - Date.parse(o.start_at) >= 50 * 60_000, "never shorter than asked");
      const r = o.rules, t = (x: string | null) => Date.parse(x!);
      assert.ok(t(r.free_cancel_until) <= t(r.change_until) && t(r.change_until) <= t(r.arrive_from) && t(r.arrive_from) <= t(o.start_at) && t(o.start_at) < t(r.held_until) && t(o.end_at) <= t(r.leave_by), "deadlines in order");
      assert.ok(r.fees.late_cancel! > 0 && r.fees.no_show! > 0);
    }
    // A long truck isn't offered bays for rigids.
    const all = await api<{ options: BayOption[] }>("GET", `${F}/slots?plate=PN74%20EVH&at=${at.toISOString()}&limit=50`);
    const small = await api<{ options: BayOption[] }>("GET", `${F}/slots?plate=YD74%20ZRO&at=${at.toISOString()}&limit=50`);
    assert.notDeepEqual(all.data.options.map((o) => o.book.booking_location_id).sort(), small.data.options.map((o) => o.book.booking_location_id).sort());

    // Every option can really be booked: post back what came, by id or by plate.
    const first = await api<BookingRow>("POST", `${F}/bookings`, near.data.options[0].book);
    assert.equal(first.status, 201);
    const again = await api<BookingRow>("POST", `${F}/bookings`, near.data.options[0].book);
    assert.deepEqual([again.status, again.data.id], [200, first.data.id], "sending it again doesn't book twice");
    const clash = await api<BookingRow>("POST", `${F}/bookings`, near.data.options[1].book);
    assert.deepEqual([clash.status, clash.error?.code], [409, "TRUCK_ALREADY_BOOKED"]);
    const { vehicle_id: _v, ...rest } = near.data.options[1].book;
    const byPlate = await api<BookingRow>("POST", `${F}/bookings`, { ...rest, plate: "ls25 cld" });
    assert.ok([201, 409, 422].includes(byPlate.status));
    assert.equal((await api("POST", `${F}/bookings`, { ...rest, plate: "NO PLATE" })).status, 404);
    await s.ctx.flush();
    const B = `${F}/bookings/${first.data.id}`;
    assert.equal((await api<BookingRow>("GET", B)).data.reservation_status, "RESERVED");
    await api("GET", `${F}/bookings`);
    await api("PATCH", B, { notes: "Load 42" });
    assert.equal((await fetch(`${s.url}/sandbox/bookings/${first.data.id}/arrive`, { method: "POST" })).status, 200);
    await s.ctx.flush();
    assert.equal((await api<BookingRow>("GET", B)).data.session?.status, "ACTIVE");
    assert.equal((await fetch(`${s.url}/sandbox/bookings/${first.data.id}/finish`, { method: "POST" })).status, 200);
    await s.ctx.flush();
    assert.ok((await api<BookingRow>("GET", B)).data.cdr);
    const later = await api<{ options: BayOption[] }>("GET", `${F}/slots?plate=KX25HGV&at=${new Date(at.getTime() + 86_400_000).toISOString()}`);
    const second = await api<BookingRow>("POST", `${F}/bookings`, later.data.options[0].book);
    await s.ctx.flush();
    const move = (t: string) => new Date(Date.parse(t) + 3_600_000).toISOString();
    await api("POST", `${F}/bookings/${second.data.id}/change`, { start_at: move(second.data.start_at), end_at: move(second.data.end_at) });
    await s.ctx.flush();
    await api("POST", `${F}/bookings/${second.data.id}/cancel`, { reason: "TRAFFIC" });

    const v = await api<{ id: string }>("POST", `${F}/vehicles`, { name: "New", plate: "AB12 CDE", token_uid: "VID:001122334455", start_method: "AUTOCHARGE" });
    await api("PUT", `${F}/vehicles/${v.data.id}`, { battery_kwh: 600 });
    await api("GET", `${F}/vehicles`);
    await api("DELETE", `${F}/vehicles/${v.data.id}`);
    const d = await api<{ id: string }>("POST", `${F}/drivers`, { name: "Alex" });
    await api("PUT", `${F}/drivers/${d.data.id}`, { name: "Alex Smith" });
    await api("GET", `${F}/drivers`);
    await api("DELETE", `${F}/drivers/${d.data.id}`);

    const visit = `${F}/depot-visits/5b0e7c1e-2f4a-4c11-9e59-0d3a3b1f2a77`;
    const stay = { depot_id: "yard", plate: "KX25 HGV", charger_id: null, arrive_at: at.toISOString(), depart_at: move(move(at.toISOString())), soc_start: 25, soc_target: 60 };
    assert.equal((await api("PUT", visit, stay)).status, 201);
    assert.equal((await api("PUT", visit, stay)).status, 200);
    assert.equal((await api("PUT", visit, { ...stay, plate: "NO PLATE" })).status, 400);
    await api("GET", `${F}/depot-visits`);
    await api("GET", `${F}/depots/yard/plan`);
    await api("DELETE", visit);
    const sent = await api<{ accepted: number; rejected: unknown[] }>("POST", `${F}/telemetry`, { readings: [{ plate: "KX25HGV", soc_pct: 50 }, { plate: "NOPE", soc_pct: 1 }] });
    assert.deepEqual([sent.data.accepted, sent.data.rejected.length], [1, 1]);
    await api("GET", `${F}/telemetry`);
    await api("GET", "/network");

    for (const bad of ["", "?plate=NOPE", "?plate=PN74EVH&at=yesterday", "?plate=PN74EVH&lat=52", "?plate=PN74EVH&minutes=0", "?plate=PN74EVH&limit=999"]) {
      assert.ok([400, 404].includes((await api("GET", `${F}/slots${bad}`)).status), bad);
    }
    const every = Object.values(spec.paths).flatMap((p) => Object.values(p).map((o) => o.operationId));
    assert.deepEqual(every.filter((id) => !used.has(id)), [], "every described operation is tried here");
  } finally { await s.close(); }
});

test("keys: read-only can search but not book, wrong keys and other fleets get nothing", async () => {
  const s = await startSandbox({ port: 0, quiet: true });
  try {
    const ro = client(s.url, SANDBOX_READ_KEY);
    const found = await ro<{ options: BayOption[] }>("GET", `/fleets/${s.fleetId}/slots?plate=PN74EVH&flex_minutes=1440`);
    assert.equal(found.status, 200);
    assert.equal((await ro("POST", `/fleets/${s.fleetId}/bookings`, found.data.options[0].book)).status, 403);
    assert.equal((await client(s.url, `fck_${"x".repeat(43)}`)("GET", "/key")).status, 401);
    const other = await fetch(`${s.url}/api/fleets/10000000-0000-0000-0000-00000000000b/slots?plate=PN74EVH`, { headers: { "X-API-Key": SANDBOX_KEY } });
    assert.equal(other.status, 403);
    assert.equal((await fetch(`${s.url}/api/me`)).status, 401, "no one is signed in to the sandbox");
  } finally { await s.close(); }
});

test("the examples run as they are, and the webhook example only accepts genuine deliveries", async () => {
  const got: { raw: string; sig: string }[] = [];
  const hook = createServer((req, res) => { let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => { got.push({ raw, sig: String(req.headers["depotcharge-signature"]) }); res.writeHead(204).end(); }); });
  await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
  const s = await startSandbox({ port: 0, quiet: true, webhook: `http://127.0.0.1:${(hook.address() as { port: number }).port}/hook` });
  try {
    const run = async (cmd: string, file: string, env = {}) => (await promisify(execFile)(cmd, [new URL(`../examples/${file}`, import.meta.url).pathname], { env: { ...process.env, DEPOTCHARGE_URL: `${s.url}/api`, NO_PROXY: "localhost,127.0.0.1", no_proxy: "localhost,127.0.0.1", ...env } })).stdout;
    assert.match(await run(process.execPath, "node/book-a-bay.mjs"), /Connected to Sandbox Haulage[\s\S]*RESERVED/);
    assert.match(await run(process.execPath, "node/send-truck-data.mjs"), /accepted: 2, rejected: 0/);
    assert.match(await run("python3", "python/book_a_bay.py", { TRUCK: "KX25 HGV" }), /RESERVED/);
    await s.ctx.flush();
    assert.ok(got.some((x) => JSON.parse(x.raw).type === "booking.confirmed"));

    const source = readFileSync(new URL("../examples/node/webhook-receiver.mjs", import.meta.url), "utf8");
    const { genuine } = (await import(`data:text/javascript,${encodeURIComponent(source.slice(0, source.indexOf("createServer(async")))}`)) as { genuine(raw: string, sig: string, secret: string, now?: number): boolean };
    const { raw, sig } = got[0];
    assert.ok(genuine(raw, sig, SANDBOX_WEBHOOK_SECRET));
    assert.ok(!genuine(raw + " ", sig, SANDBOX_WEBHOOK_SECRET));
    assert.ok(!genuine(raw, sig, "whsec_other"));
    assert.ok(!genuine(raw, sig, SANDBOX_WEBHOOK_SECRET, Date.now() + 10 * 60_000), "too old");
    assert.ok(!genuine(raw, "", SANDBOX_WEBHOOK_SECRET));
  } finally { await s.close(); hook.close(); }
});
