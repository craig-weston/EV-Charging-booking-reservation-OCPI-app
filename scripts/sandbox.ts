// A complete Depotcharge on your own machine, for building an integration against: the real API, a
// sample fleet, simulated charge point operators and an API key, all in memory. Nothing to sign up
// for, nothing real is booked, and stopping it wipes everything.
//
//   npm run sandbox
//   npm run sandbox -- --port 9000 --webhook http://localhost:3000/hooks/depotcharge
//
// Extra address, only here: make a booking move on without waiting for the clock.
//   POST /sandbox/bookings/{id}/arrive | finish | no_show | operator_cancel
// ("arrive" brings the slot forward to now.)
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { createLocalCtx, dispatch } from "../server/dispatch";
import { sha256Hex } from "../server/security";
import { simControl, tick, type SimAction } from "../server/sim/cpo";
import { MemoryStore } from "../server/store/memory";
import { newDepot } from "../shared/energy/depot";
import { iso, uuid } from "../shared/util";

/** Fixed so examples work without editing. They only open this in-memory sandbox. */
export const SANDBOX_KEY = "fck_sandbox-only-key-never-use-for-real-0000000";
export const SANDBOX_READ_KEY = "fck_sandbox-read-only-key-never-for-real-0000";
export const SANDBOX_WEBHOOK_SECRET = "whsec_sandbox-only-secret";

const ACTIONS: Record<string, SimAction> = { arrive: "arrive", finish: "finish", no_show: "no_show", operator_cancel: "cpo_cancel" };

export async function startSandbox(opts: { port?: number; webhook?: string; quiet?: boolean } = {}) {
  const store = new MemoryStore();
  const server = createServer();
  // Only this machine can reach it.
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(opts.port ?? 8787, "127.0.0.1", resolve); });
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://localhost:${port}`;
  const owner = { id: "sandbox-owner", email: "owner@example.com", aal: "aal2" as const, mfa: false };
  const ctx = createLocalCtx({ store, baseUrl, simDelayMs: 300, user: owner, env: { OCPI_COUNTRY_CODE: "GB", OCPI_PARTY_ID: "DPC", ENABLE_CPO_SIMULATOR: "true" } });
  store.data.admins.push(owner.id);
  const asOwner = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await dispatch(new Request(baseUrl + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), ctx);
    const j = (await res.json()) as { data: T; error?: { message: string } };
    if (!res.ok) throw new Error(`${method} ${path}: ${j.error?.message}`);
    return j.data;
  };
  const fleet = await asOwner<{ id: string }>("POST", "/api/fleets", { name: "Sandbox Haulage", sample: true, accept_terms: true });
  await asOwner("POST", "/api/admin/simulator/connect");
  const depot = newDepot("Northampton yard");
  await asOwner("PUT", `/api/fleets/${fleet.id}/energy`, { config: { depots: [{ ...depot, id: "yard", chargers: [1, 2, 3].map((n) => ({ id: `bay-${n}`, name: `Bay ${n}`, max_kw: 150, station_id: `YARD-${n}`, evse_id: 1 })) }] } });
  for (const [key, name, role] of [[SANDBOX_KEY, "Sandbox", "planner"], [SANDBOX_READ_KEY, "Sandbox, read only", "viewer"]] as const) {
    await store.createApiKey({ id: uuid(), fleet_id: fleet.id, name, role, key_hash: await sha256Hex(key), key_hint: `…${key.slice(-4)}`, created_by: owner.id, created_at: iso(new Date()), last_used_at: null, revoked_at: null, expires_at: null });
  }
  // The real app only sends webhooks to public https addresses. Here they can go to your own machine.
  if (opts.webhook) {
    await store.createWebhook({ id: uuid(), fleet_id: fleet.id, url: opts.webhook, description: "Sandbox", secret: SANDBOX_WEBHOOK_SECRET, secret_hint: "…cret", events: [], active: true, created_by: owner.id, created_at: iso(new Date()), last_attempt_at: null, last_status: null, last_error: null, failures: 0 });
  }
  // From here on only API keys work, like any caller from outside.
  ctx.verifyUser = async () => null;

  /** A truck is only matched to its booking during the slot, so "arrive" moves the slot to now. */
  const bringForward = async (id: string) => {
    const row = await store.getBooking(id);
    if (!row || Date.parse(row.start_at) <= Date.now()) return;
    const period = { start_date_time: iso(new Date()), end_date_time: iso(new Date(Date.now() + Date.parse(row.end_at) - Date.parse(row.start_at))) };
    const sim = await store.getSimState<{ bookings: { booking: { request_id: string; period: typeof period } }[] }>("cpo");
    const theirs = sim?.bookings.find((x) => x.booking.request_id === row.request_id);
    if (sim && theirs) { theirs.booking.period = period; await store.putSimState("cpo", sim); }
    await store.updateBooking(id, { start_at: period.start_date_time, end_at: period.end_date_time });
  };

  server.on("request", (req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const url = new URL(req.url ?? "/", baseUrl);
      const body = chunks.length && req.method !== "GET" && req.method !== "HEAD" ? Buffer.concat(chunks) : undefined;
      let out: Response;
      const move = /^\/sandbox\/bookings\/([^/]+)\/([a-z_]+)$/.exec(url.pathname);
      if (move && req.method === "POST") {
        const row = await store.getBooking(move[1]);
        const action = ACTIONS[move[2]];
        if (!row || !action) out = Response.json({ error: { message: row ? `Use one of: ${Object.keys(ACTIONS).join(", ")}` : "Booking not found" } }, { status: 404 });
        else {
          try {
            if (action === "arrive") await bringForward(row.id);
            await simControl(ctx, action, row.request_id); out = Response.json({ data: await store.getBooking(row.id) });
          } catch (e) { out = Response.json({ error: { message: (e as Error).message } }, { status: 409 }); }
        }
      } else if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ocpi/") || url.pathname.startsWith("/sim/")) {
        out = await dispatch(new Request(url, { method: req.method, headers, body }), ctx);
      } else out = Response.json({ data: { sandbox: true, api: `${baseUrl}/api`, start_with: "GET /api/key", docs: "docs/integrate.md" } });
      if (!opts.quiet) console.log(`${req.method} ${url.pathname} ${out.status}`);
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(Buffer.from(await out.arrayBuffer()));
    })().catch((e) => { console.error(e); if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  // Trucks charge, leave and miss their slots as time passes, whether or not anyone is asking.
  const timer = setInterval(() => void tick(ctx).catch(() => undefined), 2000);
  return {
    url: baseUrl, fleetId: fleet.id, ctx, store,
    close: async () => { clearInterval(timer); await ctx.flush().catch(() => undefined); server.closeAllConnections(); await new Promise((r) => server.close(r)); },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flag = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const webhook = flag("webhook");
  const s = await startSandbox({ port: Number(flag("port") ?? 8787), webhook });
  console.log(`
Depotcharge sandbox, in memory. Nothing here is real.

  API             ${s.url}/api
  API key         ${SANDBOX_KEY}
  Read-only key   ${SANDBOX_READ_KEY}
  Fleet           ${s.fleetId}
  Trucks          PN74 EVH, KX25 HGV, YD74 ZRO, LS25 CLD, BK74 ADR
  Depot           yard (chargers bay-1, bay-2, bay-3)
  Webhook         ${webhook ? `${webhook}  (secret ${SANDBOX_WEBHOOK_SECRET})` : "none: add --webhook http://localhost:3000/hooks/depotcharge"}

Try it, in another terminal:

  curl -H "Authorization: Bearer ${SANDBOX_KEY}" ${s.url}/api/key
  node examples/node/book-a-bay.mjs

Ctrl+C to stop.
`);
}
