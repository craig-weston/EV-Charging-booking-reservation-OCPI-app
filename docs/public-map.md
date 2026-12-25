# Public charging map

`/map` is a public page, with no sign-in, showing every public charging site in the UK with 150 kW or more (from [open data](open-data.md)) on a street map. "Book a slot" opens the app, which asks people to sign in first.

## What it does

- **Street map** from [OpenFreeMap](https://openfreemap.org) (free, no key), recoloured at load into a night map so the pins stand out. Drawn with [MapLibre GL JS](https://maplibre.org) 6.17 (BSD-3-Clause), served from `public/vendor/maplibre-6.17.0` rather than bundled.
- **Pins** in three colours: mint for sites that suit trucks (built for them, or fleets say an artic fits), electric blue for 350 kW and up, cyan for the rest. Pins cluster when zoomed out; a cluster with truck sites has a mint ring.
- **Search** for a town, site name or postcode; **filters** for power (150 / 350 kW+), "Suits trucks", megawatt (MCS) connectors and operator.
- **The list** shows what's in view, truck sites first, then the most powerful.
- **Opening hours and facilities** from operators' feeds: a 24/7 filter and tag, and café, food, hotel, fuel, Wi-Fi, parking and shop icons where published.
- **Site details**: operator, address, whether an artic fits (operator data plus [fleets' reports](open-data.md#reports-from-fleets)), top power, chargers, connectors, bay limits where published, directions and a shareable link (`/map#site=<id>`).
- **A gateway to the app**, for sharing with anyone:
  - a welcome card on first visit;
  - "Try booking this site": a trial booking that walks through the day (bay held, gate opens on the plate, Plug & Charge, one invoice). Nothing is booked;
  - "Try the app free": the full app with sample data, at `/?demo#/book`;
  - a Share button.

  Link previews (LinkedIn, WhatsApp, Slack) use `public/og-map.jpg`, and robots.txt lets preview bots read `/map` only.
- **How booking works**: the 17-second walkthrough (`public/media/how-booking-works.mp4`) in a dialog, with each step written out beneath it, from the panel, the welcome card and each site.
- **Number-plate search**: finds a truck with DVLA and saves it in the browser as one of "Your trucks" ([number plates](number-plates.md)).
- **Near me** asks the browser for the visitor's location; it's used only in the browser.

Motion (the fly-in, pulsing rings, glowing buttons) is turned off for people who ask their device for reduced motion.

## Privacy and security

The visitor's browser fetches map images, styles and fonts straight from `tiles.openfreemap.org`, which sees their IP address and the map area; the [privacy notice](../src/legal/documents.tsx) says so. `public/_headers` allows that host in `connect-src`, MapLibre's worker from the site itself (`worker-src 'self'`), and location for "Near me" (`geolocation=(self)`). No third-party scripts are loaded.

## Code

- `src/publicmap/map.tsx`: the entry, built to `dist/map.html` by `scripts/build.mjs`.
- `src/publicmap/PublicMap.tsx`: the page and the map layers.
- `src/publicmap/logic.ts`: filters, order, search and truck access (tested in `tests/public-map.test.ts`).
- `src/publicmap/publicmap.css`: the look.

## Plan where and when to charge

Visitors type a trip as they'd say it: "Leeds to Southampton, leaving 6am with 70%".

- **Understanding the request:** `POST /api/public/trip-ask` (server/tripask.ts) asks Cloudflare Workers AI (`AI` binding in wrangler.jsonc, free daily allocation; models `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, then `@cf/zai-org/glm-4.7-flash`, after `TRIP_AI_MODEL` if set) for `{from, to, depart, battery_pct}` as JSON, and checks the answer. Without the binding, or if the answer doesn't check out, a rule-based parser (shared/trip-text.ts) answers. Limited to 10 a minute per IP.
- **The plan** (src/publicmap/trip.ts, in the browser): sites within 20 km of the line between the two places that the truck can plug into, fit and charge at 150 kW+. Each stop goes as far along as the battery (15% reserve) and the drivers' hours (45-minute break after 4½ hours) allow, preferring faster and truck-friendly sites. Every stop is at least the 45-minute break, so the charge happens in time the driver must stop anyway. It charges for what's left of the trip, up to 80%.
- **Routes:** with `ORS_API_KEY` set, trips follow a real lorry route for the truck's height, length and weight (`/api/public/route`, see [trip planner](trip-planner.md)): road distance and driving time, chargers within 20 km of the road, a solid line on the map and the OpenRouteService credit. Places can be the map's towns, postcodes or place names ([trip planner](trip-planner.md#where-from-and-where-to)). Otherwise distance is straight-line × 1.3 at 75 km/h, drawn dashed and labelled as an estimate.

The plan is drawn on the map (a line and numbered stops) and each stop opens the site's details.
