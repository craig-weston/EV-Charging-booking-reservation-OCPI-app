# Connect your fleet management system

For anyone whose software plans or tracks trucks: an FMS, a TMS, a telematics platform or a dispatch
system. With this, your users find and book HGV charging bays, and your depot charging runs itself,
without leaving your software.

It's a plain JSON API with one key per fleet. You don't need to know OCPI, and you can build and test
the whole thing on your own machine before talking to anyone.

## Book a bay in ten minutes

You need [Node.js](https://nodejs.org) 22 or newer.

**1. Start the sandbox.** The real API, a sample fleet and simulated charge point operators, all in
memory. No account needed, and nothing real is booked.

```bash
git clone https://github.com/craig-weston/EV-Charging-booking-reservation-OCPI-app.git
cd EV-Charging-booking-reservation-OCPI-app
npm install
npm run sandbox
```

**2. Check your key.** In another terminal:

```bash
export KEY=fck_sandbox-only-key-never-use-for-real-0000000
export API=http://localhost:8787/api

curl -H "Authorization: Bearer $KEY" $API/key
```

```json
{ "data": { "name": "Sandbox", "access": "book",
            "fleet": { "id": "b7f743ad-…", "name": "Sandbox Haulage" }, "server_time": "…" } }
```

Every other call needs that fleet id: `export FLEET=b7f743ad-…`

**3. Find a bay.** Say which truck, roughly when, and where:

```bash
curl -H "Authorization: Bearer $KEY" \
  "$API/fleets/$FLEET/slots?plate=PN74EVH&minutes=45&lat=52.35&lon=-1.17&radius_km=150"
```

You get bays that truck actually fits, nearest first, with the price and power. Each one has a `book`
object.

**4. Book it.** Post that `book` object back, exactly as it came:

```bash
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{ "vehicle_id": "…", "cpo_country_code": "GB", "cpo_party_id": "VHL",
        "booking_location_id": "VHL-LUT-CCS", "start_at": "…", "end_at": "…" }' \
  $API/fleets/$FLEET/bookings
```

The operator confirms within seconds: `reservation_status` goes from `PENDING` to `RESERVED`.

The same thing as a script you can copy from: [Node.js](../examples/node/book-a-bay.mjs) or
[Python](../examples/python/book_a_bay.py). Neither needs anything installed.

## What to connect

Do as much or as little as you like. Most systems start with the first.

| Your users want to… | Your system | Call |
| --- | --- | --- |
| Book a charging stop on a route | asks for bays, then books one | `GET …/slots`, `POST …/bookings` |
| See if it's confirmed, late or finished | listens for changes | [Webhooks](webhooks.md) |
| Move or cancel it when plans change | sends the change | `POST …/bookings/{id}/change`, `…/cancel` |
| Have trucks charged before they leave the depot | sends each stay | `PUT …/depot-visits/{your id}` |
| Plan with real battery levels | sends readings | `POST …/telemetry` |
| Put charging costs against a job | reads the charge record | `GET …/bookings/{id}` → `cdr` |
| Keep one list of trucks and drivers | sends changes | `POST` or `PUT …/vehicles`, `…/drivers` |

The [API reference](api.md) covers them all. The same thing for machines is
[openapi.json](../public/openapi.json): import it into Postman or Insomnia, or generate a client for
C#, Java, Go and others with [OpenAPI Generator](https://openapi-generator.tech).

## How your data lines up

| In your system | Here | Notes |
| --- | --- | --- |
| Registration | `plate` | Use it anywhere a truck is needed. Spaces and case don't matter, so there are no ids to store |
| Truck size, weight, ADR | `length_cm`, `height_cm`, `gross_weight_kg`, `dangerous_goods` | Fill these in, so trucks are only offered bays they fit |
| Connector and top charging speed | `connector_types`, `max_charge_kw` | `IEC_62196_T2_COMBO` is CCS2, `MCS` is megawatt |
| How charging starts | `start_method`, `token_uid` | The truck's Plug & Charge contract id, or its Autocharge id. This is what replaces the card |
| Trip or job number | the id in `depot-visits/{id}` | A UUID made from your number ([example](../examples/node/send-truck-data.mjs)), so sending it again updates it |
| Times | `start_at`, `arrive_at`… | ISO 8601 with a time zone: `2026-10-28T13:00:00Z` |

## Things worth getting right

- **Show the deadlines.** Each bay's `rules` say how late the truck can be, when cancelling stops being
  free, and the fees. They differ by operator ([booking rules](booking-rules.md)).

- **Retry safely.** If a booking request times out, send the same one again. The same truck, bay and
  time returns the booking you already have (status 200), not a second one. The same goes for depot
  visits and battery readings.
- **Prefer webhooks to polling.** If you must poll, once every 30 seconds is plenty.
- **Show our error messages.** `error.message` is written for people, such as "Height limit 4.2 m
  (vehicle 4.6 m)". Use `error.code` for logic.
- **Slow down on 429.** Wait the number of seconds in `Retry-After`.
- **Keep keys on your server.** Never in a browser or an app. Each fleet makes its own key, and can
  revoke it.
- **Check webhook signatures** over the exact bytes you received ([example](../examples/node/webhook-receiver.mjs)).

## Test the awkward cases

The sandbox lets you move a booking on instead of waiting for tomorrow:

```bash
curl -X POST http://localhost:8787/sandbox/bookings/$BOOKING/arrive           # brings the slot to now, and charging starts
curl -X POST http://localhost:8787/sandbox/bookings/$BOOKING/finish           # charge record follows
curl -X POST http://localhost:8787/sandbox/bookings/$BOOKING/no_show
curl -X POST http://localhost:8787/sandbox/bookings/$BOOKING/operator_cancel
```

To receive webhooks on your own machine:

```bash
node examples/node/webhook-receiver.mjs
npm run sandbox -- --webhook http://localhost:3000/hooks/depotcharge
```

Before you go live, check your system copes when: no bay is found, the slot has just gone (409
`SLOT_UNAVAILABLE`), the truck is already booked then (409 `TRUCK_ALREADY_BOOKED`), the truck doesn't fit (422), the operator says no (`REJECTED`), the operator
cancels later, and the same webhook arrives twice.

## Go live

1. **Get a deployment.** Use the hosted app at `https://depotcharge.craigweston.co.uk/api`, or
   [run your own](deploy.md); it's open source and the free tiers are enough to start.
2. **Each fleet creates a key** in Settings → API keys, and gives it to your system.
3. **Change the base URL and key.** Nothing else in your code changes.
4. **The fleet adds your webhook address** in Settings → Webhooks, and gives you the signing secret.

Real bays appear as real operators connect. Until then a deployment can switch on the simulated
operators, which are clearly named as demos.

## Get help

[Open an integration request](https://github.com/craig-weston/EV-Charging-booking-reservation-OCPI-app/issues/new?template=integration.yml)
and say which system you're connecting and what you need. If your system can only send files, or
needs a field that isn't here, ask: that's useful to know.

This hasn't been tried with any particular FMS product yet. If you connect one, tell us how it went
and we'll add what you learned here.
