// Receive Depotcharge webhooks and check they're genuine. Node 18+, nothing to install.
//
//   node examples/node/webhook-receiver.mjs
//   npm run sandbox -- --webhook http://localhost:3000/hooks/depotcharge
//   node examples/node/book-a-bay.mjs
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const SECRET = process.env.DEPOTCHARGE_WEBHOOK_SECRET ?? "whsec_sandbox-only-secret";
const PORT = Number(process.env.PORT ?? 3000);
const seen = new Set(); // use your database for this in production

/** Check the signature over the exact bytes received, before parsing them. */
export function genuine(rawBody, header, secret, now = Date.now()) {
  const parts = Object.fromEntries((header ?? "").split(",").map((p) => p.split("=")));
  const expected = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest();
  const given = Buffer.from(parts.v1 ?? "", "hex");
  const fresh = Math.abs(now / 1000 - Number(parts.t)) < 300;
  return fresh && given.length === expected.length && timingSafeEqual(given, expected);
}

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (req.method !== "POST" || !genuine(raw, req.headers["depotcharge-signature"], SECRET)) return res.writeHead(401).end();
  res.writeHead(204).end(); // answer first, then do the work

  const event = JSON.parse(raw);
  if (seen.has(event.id)) return; // a repeat delivery
  seen.add(event.id);
  const b = event.data.booking;
  console.log(b ? `${event.type}: ${b.plate}, ${b.start_at} to ${b.end_at}, ${b.status}` : event.type);
}).listen(PORT, () => console.log(`Listening on http://localhost:${PORT}/hooks/depotcharge`));
