# API reference

New here? [Connect your fleet management system](integrate.md) gets you from nothing to a booked bay
in ten minutes. This page is the detail. The machine-readable version is
[openapi.json](../public/openapi.json), also served by every deployment at `/openapi.json`.

## The basics

- **Base URL:** `https://your-deployment/api`, or `http://localhost:8787/api` for the sandbox.
- **Sign in:** send the fleet's key with every request, as `Authorization: Bearer fck_…` or
  `X-API-Key: fck_…`.
- **Answers** are JSON: the result in `data`, or an `error` with a `message` for people and often a
  `code` for software.
- **Times** are ISO 8601 with a time zone, such as `2026-10-28T13:00:00Z`.
- **Trucks** can be named by `plate` instead of `vehicle_id` when finding bays, booking, sending depot
  visits and sending readings.

## Calls

All under `/fleets/{fleet_id}` unless shown otherwise. **W** needs a key that can book.

| Call | | What it does |
| --- | --- | --- |
| `GET /key` (no fleet) | | Checks the key and tells you its fleet |
| `GET …/slots` | | [Finds bays](#finding-bays) a truck can book |
| `POST …/bookings` | W | [Books](#booking) one |
| `GET …/bookings?from=&to=` | | Bookings and recent events |
| `GET …/bookings/{id}` | | One booking, with live charging (`session`) and the charge record (`cdr`) |
| `PATCH …/bookings/{id}` | W | Sets `driver_id` or `notes` |
| `POST …/bookings/{id}/change` | W | Asks for a new `start_at` and `end_at` |
| `POST …/bookings/{id}/cancel` | W | Cancels, with an optional `reason`: `TRAFFIC`, `BROKEN_VEHICLE` or `NO_CANCELED` (no reason given) |
| `GET`, `POST …/vehicles` · `PUT`, `DELETE …/vehicles/{id}` | W | Trucks |
| `GET`, `POST …/drivers` · `PUT`, `DELETE …/drivers/{id}` | W | Drivers |
| `PUT`, `DELETE …/depot-visits/{your uuid}` · `GET …/depot-visits` | W | [Stays at your depot](telematics.md#arrival-and-departure-times-from-your-planning-system) |
| `GET …/depots/{depot_id}/plan` | | The [depot charging plan](depot-charging.md) |
| `GET`, `POST …/telemetry` | W | [Battery readings](telematics.md) |
| `GET /network` (no fleet) | | Every operator's sites, calendars and prices as raw OCPI 2.3.0, if you'd rather do your own matching |

## Finding bays

`GET /fleets/{fleet_id}/slots`

| Query | Default | |
| --- | --- | --- |
| `plate` or `vehicle_id` | required | The truck |
| `at` | now | When you'd like to start |
| `minutes` | 45 | How long. Rounded up to what each site sells |
| `flex_minutes` | 120 | How far the start may move, earlier or later |
| `lat`, `lon`, `radius_km` | anywhere, 50 km | Only sites around here, measured in a straight line |
| `limit` | 10 | Up to 50 |

Only bays the truck fits are returned: connector, height, length, width, weight and dangerous goods.
With a place, the nearest come first. Without one, the closest to your time.

```json
{ "data": {
  "vehicle": { "id": "…", "name": "Tractor 01", "plate": "PN74 EVH" },
  "options": [{
    "site": { "name": "Kestrel Doncaster iPort", "address": "iPort Avenue", "city": "Rossington",
              "postal_code": "DN11 0BG", "lat": 53.47205, "lon": -1.09905,
              "operator": "Kestrel Charge (demo)", "distance_km": 124.9 },
    "start_at": "2026-12-23T12:15:00Z", "end_at": "2026-12-23T13:00:00Z", "shift_minutes": 4,
    "connector": "IEC_62196_T2_COMBO", "power_kw": 350,
    "hands_free": false, "notes": ["Chargers don't support Plug & Charge"],
    "price": { "currency": "GBP", "per_kwh": 0.61, "booking_fee": 6.75,
               "estimated_kwh": 223, "estimated_total": 142.86, "tax_included": false },
    "rules": { "change_until": "2026-12-23T11:45:00Z", "free_cancel_until": "2026-12-23T11:15:00Z",
               "arrive_from": "2026-12-23T11:55:00Z", "held_until": "2026-12-23T12:45:00Z",
               "leave_by": "2026-12-23T13:10:00Z",
               "fees": { "late_cancel": 10, "no_show": 30, "overstay_per_hour": 50 },
               "terms_url": "https://example.com/kestrel/terms" },
    "already_booked": null, "tight_drive": null,
    "book": { "vehicle_id": "…", "cpo_country_code": "GB", "cpo_party_id": "KCH",
              "booking_location_id": "KCH-DON-CCS",
              "start_at": "2026-12-23T12:15:00Z", "end_at": "2026-12-23T13:00:00Z" }
  }]
} }
```

- **`hands_free`** means the number plate opens the gate and charging starts by itself. If it's
  false, `notes` says what the driver should expect.
- **`price`** is the operator's published price, before any margin the platform adds. The total is an
  estimate for the slot. It's null if the operator hasn't given prices.

- **`rules`** are this operator's deadlines for this slot, already worked out as times, and what it
  costs to miss them. Show them before your user books ([booking rules](booking-rules.md)).

## Booking

`POST /fleets/{fleet_id}/bookings` with an option's `book` object. You can add `driver_id`,
`power_required_kw` and `notes`, or use `plate` instead of `vehicle_id`.

**Sending it twice is safe.** If you didn't get an answer, send it again: the same truck, bay and time
returns the booking you already have, with status 200 instead of 201. Wait for the first request to
finish or time out before retrying.

**If the truck is already booked then,** you get 409 `TRUCK_ALREADY_BOOKED` and nothing is booked. Show
your user the message. If they mean it, send the request again with `"allow_overlap": true`. Changing a
booking's time works the same way. To know before you try, look at `already_booked` on each option from
`slots`: it's the clashing booking, or null.

**If the truck probably can't get there in time** from its last booking, or on to its next, the option has
a `tight_drive` with the estimated drive and the gap. This is only a warning. The booking isn't refused, so
show it before your user books.

| `reservation_status` | Means |
| --- | --- |
| `PENDING` | Sent. The operator usually answers within seconds |
| `RESERVED` | Confirmed. The bay is held |
| `REJECTED`, `FAILED` | The operator said no, or couldn't be reached. Try another option |
| `FULFILLED` | The truck arrived and used it |
| `CANCELED`, `NO_SHOW` | Cancelled by either side, or released because the truck didn't come |

A change keeps the old time, with `pending_action` set, until the operator accepts it.

**The driver's pass** is a page with directions, the arrival window and live status:
`https://your-deployment/#/pass/{pass_token}`. Anyone with the link can open it, so send it only to the
driver.

## Errors and limits

| Status | Means |
| --- | --- |
| 400 | Something in the request is missing or wrong |
| 401 `INVALID_API_KEY` | The key is unknown, revoked or expired |
| 403 `API_KEY_SCOPE` | Keys can't do this. A plain 403 means the key is read-only |
| 404 | Not found, or it belongs to another fleet |
| 409 `SLOT_UNAVAILABLE` | The slot has gone, so search again |
| 409 `TRUCK_ALREADY_BOOKED` | This truck has a booking at that time. [Ask, then send `allow_overlap`](#booking) |
| 409 | Not possible now. The message says why |
| 413 | The request is over 256 KB |
| 422 | The truck doesn't fit this bay. The message says why |
| 429 | Too many requests from your address (300 a minute). Wait for `Retry-After` seconds |
| 5xx | Our side. Try again shortly; the message has a reference to quote |

## API keys

A fleet owner creates keys in **Settings → API keys**, either **Book and read** or **Read only**.

- A key works for one fleet. It can't manage the team, change settings, export data, see the activity
  log or use admin pages.
- It's shown once. Only a hash is stored, so a lost key is replaced, not recovered.
- Keys can expire after 90 days or a year, or not at all. Revoking one stops it straight away.
- Each shows when it was last used, and bookings made with one record it in `created_by_key`.

Keys start with `fck_`, so a leaked one is easy to spot in logs and repositories. Treat it like a
password: keep it in your server's secret store, never in code, a browser or an app.
