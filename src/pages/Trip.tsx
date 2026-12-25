// Plan a trip: charging stops along a long-distance route, each with a bookable slot, booked in
// one go. The route is a real lorry route for this truck's size when the deployment has an
// OpenRouteService key (src/app/route.ts), otherwise a straight-line estimate, and the page says
// which. Speed and consumption are averages, shown with the assumptions so the planner can adjust them.
import { useEffect, useMemo, useState } from "react";
import type { BookingRow } from "../../shared/model";
import { CITIES } from "../map/ukmap";
import { useApp } from "../app/state";
import { clashes, tooTight } from "../../shared/booking/overlap";
import { bookingPlace, placeOf } from "../app/network";
import { ClashNote } from "../components/ClashNote";
import { ApiFailure } from "../app/backend";
import { DEFAULT_TZ, fmtDay, fmtDuration, fmtRange, fmtTime } from "../app/format";
import { DEFAULT_KWH_PER_KM, planTrip, type TripPlan } from "../app/trip";
import { useTruckRoute } from "../app/route";
import { usePlace } from "../app/place";
import { TripMap } from "../components/TripMap";
import { href, navigate } from "../app/router";
import { Empty, Field, Icon, Plate, Spinner, StatusBadge } from "../ui/ui";
import { localDateKey, localToUtc, MINUTE, ceilToStep } from "../../shared/util";

const PLACES = [...CITIES].sort((a, b) => a.name.localeCompare(b.name));
const miles = (km: number) => Math.round(km * 0.621371);
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function TripPage() {
  const { vehicles, drivers, network, now, api, fleetId, upsertBooking, bookings, toast, refreshNetwork, backend } = useApp();
  const active = vehicles.filter((v) => v.active);
  const [vehicleId, setVehicleId] = useState<string>("");
  // A town from the list, a postcode (NN4 7AB) or a place name: looked up as it's typed.
  const [fromText, setFromText] = useState("London");
  const [toText, setToText] = useState("Glasgow");
  const fromAt = usePlace(backend.publicApi, fromText), toAt = usePlace(backend.publicApi, toText);
  const from = fromAt.place, to = toAt.place;
  const fromName = from?.name ?? fromText.trim(), toName = to?.name ?? toText.trim();
  const samePlace = !!from && !!to && from.lat === to.lat && from.lon === to.lon;
  const tomorrow = new Date(now.getTime() + 24 * 60 * MINUTE);
  const [date, setDate] = useState(localDateKey(tomorrow, DEFAULT_TZ));
  const [time, setTime] = useState("05:00");
  const [startPct, setStartPct] = useState("90");
  const [kwhPerKm, setKwhPerKm] = useState("");
  const [speed, setSpeed] = useState("");
  const [driverId, setDriverId] = useState("");
  const [booking, setBooking] = useState(false);
  const [booked, setBooked] = useState<(string | { error: string })[]>([]);

  useEffect(() => { void refreshNetwork().catch(() => undefined); }, [refreshNetwork]);
  useEffect(() => {
    if (!vehicleId && active.length) setVehicleId((active.find((v) => v.vehicle_type === "TRUCK_WITH_TRAILER" || v.vehicle_type === "SEMI_TRACTOR") ?? active[0]).id);
  }, [active, vehicleId]);
  const vehicle = active.find((v) => v.id === vehicleId) ?? null;
  const defaultKpk = vehicle ? DEFAULT_KWH_PER_KM[vehicle.vehicle_type] ?? 1.2 : 1.2;
  // A real lorry route for this truck's size, when the deployment has one (else the estimate).
  const routing = useTruckRoute(backend.publicApi, from, to, vehicle);
  const route = routing.route;

  const depart = useMemo(() => {
    const [y, m, d] = date.split("-").map(Number);
    const [hh, mm] = time.split(":").map(Number);
    const t = y && m && d ? localToUtc(y, m, d, hh || 0, mm || 0, DEFAULT_TZ) : now;
    return t < now ? ceilToStep(new Date(now.getTime() + 15 * MINUTE), 15) : t;
  }, [date, time, now]);

  const minute = Math.floor(now.getTime() / 60_000);
  const inputs = JSON.stringify([vehicleId, from && [from.lat, from.lon], to && [to.lat, to.lon], depart.toISOString(), startPct, kwhPerKm, speed, route?.km ?? null]);
  // Once booking starts, the plan stays as booked: its own bookings take those slots, so planning
  // again would move the stops.
  const [frozen, setFrozen] = useState<{ inputs: string; plan: TripPlan } | null>(null);
  const live: TripPlan | null = useMemo(() => {
    if (!network || !vehicle || !from || !to || samePlace) return null;
    return planTrip({
      net: network, vehicle, from, to, depart, now: new Date(minute * 60_000),
      startSoc: Math.min(100, Math.max(5, Number(startPct) || 90)) / 100,
      kwhPerKm: Number(kwhPerKm) > 0 ? Number(kwhPerKm) : undefined,
      speedKmh: Number(speed) >= 30 && Number(speed) <= 90 ? Number(speed) : undefined,
      route,
    });
  }, [network, vehicle, from, to, samePlace, depart, minute, startPct, kwhPerKm, speed, route]);
  const plan = frozen && frozen.inputs === inputs ? frozen.plan : live;
  // New inputs mean a new plan with nothing booked from it yet.
  useEffect(() => { setBooked([]); setFrozen(null); }, [inputs]);

  const bookAll = async () => {
    if (!plan || !vehicle || !fleetId) return;
    setFrozen({ inputs, plan });
    setBooking(true);
    const results: (string | { error: string })[] = [];
    for (const [i, s] of plan.stops.entries()) {
      if (typeof booked[i] === "string") { results.push(booked[i]); continue; }
      try {
        const row = await api<BookingRow>("POST", `/fleets/${fleetId}/bookings`, {
          vehicle_id: vehicle.id, driver_id: driverId || null, cpo_country_code: s.bl.country_code, cpo_party_id: s.bl.party_id,
          booking_location_id: s.bl.id, start_at: s.slot.start.toISOString(), end_at: s.slot.end.toISOString(), power_required_kw: null,
          ...(clash ? { allow_overlap: true } : {}),
          notes: `Trip ${fromName} to ${toName}, stop ${i + 1} of ${plan.stops.length}`,
        });
        upsertBooking(row);
        results.push(row.reservation_status === "FAILED" ? { error: "The operator didn't accept this slot" } : row.id);
      } catch (e) {
        results.push({ error: e instanceof ApiFailure ? e.message : "Couldn't send the booking request" });
      }
      setBooked([...results]);
    }
    setBooking(false);
    const ok = results.filter((r) => typeof r === "string").length;
    toast(ok === plan.stops.length ? `All ${ok} stops requested` : `${ok} of ${plan.stops.length} stops requested`, ok === plan.stops.length ? "info" : "bad");
  };
  // Stops at a time this truck is already booked somewhere else (its own trip's bookings don't count).
  const own = booked.filter((x): x is string => typeof x === "string");
  const clash = plan && vehicle ? plan.stops.flatMap((s, i) => (typeof booked[i] === "string" ? [] : clashes(bookings, vehicle.id, s.slot.start, s.slot.end, own)))[0] : undefined;
  const tight = clash || !plan || !vehicle ? null : plan.stops.map((s, i) => (typeof booked[i] === "string" ? null : tooTight(bookings, vehicle.id, placeOf(s.location), s.slot.start, s.slot.end, bookingPlace(network), own))).find(Boolean) ?? null;
  const allBooked = !!plan && plan.stops.length > 0 && plan.stops.every((_, i) => typeof booked[i] === "string");

  if (active.length === 0) {
    return <div className="page"><div className="panel"><Empty icon="route" title="Add a truck first" action={<a className="btn primary" href={href("/fleet", { add: 1 })}>Add vehicle</a>}>Trips are planned for one truck: its battery, connectors and size decide where it can charge.</Empty></div></div>;
  }

  return (
    <div className="page trip">
      <div className="page-head">
        <div>
          <a className="xs muted back-link" href={href("/book")}><Icon name="chevronLeft" size="sm" />Book</a>
          <h1>Plan a trip</h1>
          <div className="sub">Charging stops along a long run, lined up with the driver's breaks, booked in one go.</div>
        </div>
      </div>

      <div className="trip-grid">
        <section className="panel trip-form">
          <div className="panel-body stack gap-16">
            <Field label="Truck">{(id) => (
              <select id={id} className="select" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
                {active.map((v) => <option key={v.id} value={v.id}>{v.plate}, {v.name}{v.battery_kwh ? ` (${v.battery_kwh} kWh)` : ""}</option>)}
              </select>
            )}</Field>
            <div className="trip-two">
              <PlaceField label="From" text={fromText} onText={setFromText} at={fromAt} />
              <PlaceField label="To" text={toText} onText={setToText} at={toAt} />
            </div>
            <datalist id="trip-places">{PLACES.map((c) => <option key={c.name} value={c.name} />)}</datalist>
            <div className="trip-two">
              <Field label="Leaves on">{(id) => <input id={id} className="input" type="date" value={date} min={localDateKey(now, DEFAULT_TZ)} onChange={(e) => setDate(e.target.value)} />}</Field>
              <Field label="At">{(id) => <input id={id} className="input" type="time" step={900} value={time} onChange={(e) => setTime(e.target.value)} />}</Field>
            </div>
            <Field label="Battery when it leaves (%)">{(id) => <input id={id} className="input" inputMode="numeric" value={startPct} onChange={(e) => setStartPct(e.target.value)} />}</Field>
            <Field label="Driver" hint="Optional. Gets the pass for every stop.">{(id) => (
              <select id={id} className="select" value={driverId} onChange={(e) => setDriverId(e.target.value)}>
                <option value="">Not assigned yet</option>
                {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            )}</Field>
            <details className="disclose">
              <summary>Assumptions</summary>
              <div className="stack gap-12" style={{ marginTop: 12 }}>
                <Field label="Energy use (kWh per km)" hint={`Default for this truck: ${defaultKpk}`}>{(id) => <input id={id} className="input" inputMode="decimal" placeholder={String(defaultKpk)} value={kwhPerKm} onChange={(e) => setKwhPerKm(e.target.value)} />}</Field>
                <Field label="Average speed (km/h)" hint={route ? "From the route's own driving time. HGVs are limited to 56 mph." : "Including traffic; HGVs are limited to 56 mph."}>{(id) => <input id={id} className="input" inputMode="numeric" placeholder={String(plan?.assumptions.speedKmh ?? 70)} value={speed} onChange={(e) => setSpeed(e.target.value)} />}</Field>
                <p className="xs muted">
                  {route
                    ? <>The route is a lorry route for this truck{sizeWords(vehicle) ? ` (${sizeWords(vehicle)})` : ""}, avoiding roads it can't use. Add its height, width, length and weight in Fleet for the best route. </>
                    : <>Distance is the straight line plus 20% for roads{routing.loading ? " while the lorry route loads" : ""}. </>}
                  Stops charge to 80% and last at least 45 minutes, so each one covers the break due after 4 h 30 of driving. The truck arrives with at least 15%.
                </p>
              </div>
            </details>
          </div>
        </section>

        <section className="panel trip-plan" aria-live="polite">
          {!plan ? (
            <Empty icon="route" title={samePlace ? "Pick two different places" : !from || !to ? (fromAt.loading || toAt.loading ? "Finding the place…" : "Choose where from and where to") : "Planning…"} />
          ) : (
            <>
              <div className="trip-summary">
                <div><b className="num">{miles(plan.totalKm)} miles</b><span className="xs muted">{route ? "lorry route" : "estimate"}, about {fmtDuration(plan.drivingMin)} driving</span></div>
                <div><b className="num">{plan.stops.length}</b><span className="xs muted">{plan.stops.length === 1 ? "charging stop" : "charging stops"}</span></div>
                <div><b className="num">{plan.ok ? fmtTime(plan.arriveAt) : "—"}</b><span className="xs muted">{plan.ok ? `arrives ${fmtDay(plan.arriveAt, now).toLowerCase()}, ${pct(plan.arriveSoc)}` : "can't finish"}</span></div>
              </div>
              {from && to && (
                <>
                  <TripMap line={route?.line ?? null} from={from} to={to} real={!!route}
                    stops={plan.stops.map((s) => ({ name: s.name, lat: Number(s.location.coordinates.latitude), lon: Number(s.location.coordinates.longitude) }))} />
                  <p className="xs muted trip-map-note">{route ? route.attribution : "Straight-line estimate: real lorry routes aren't switched on for this site yet."}</p>
                </>
              )}
              <ol className="trip-steps">
                <li className="trip-end"><span className="trip-dot" aria-hidden="true" /><div><b>Leave {fromName}</b><div className="xs muted">{fmtDay(depart, now)}, {fmtTime(depart)} · battery {pct(Math.min(100, Math.max(5, Number(startPct) || 90)) / 100)}</div></div></li>
                {plan.stops.map((s, i) => {
                  const r = booked[i];
                  const row = typeof r === "string" ? bookings.find((b) => b.id === r) : null;
                  return (
                    <li key={`${s.siteKey}-${i}`} className="trip-stop">
                      <span className="trip-dot charge" aria-hidden="true"><Icon name="zap" size="sm" /></span>
                      <div className="trip-card">
                        <div className="row gap-8 wrap" style={{ alignItems: "center" }}>
                          <b className="grow">{s.name}</b>
                          {s.assessment.zeroTouch && <span className="tag ok">No card needed</span>}
                          {row && <StatusBadge booking={row} />}
                        </div>
                        <div className="small">{fmtDay(s.slot.start, now)}, {fmtRange(s.slot.start, s.slot.end)}{s.waitMin > 5 ? ` · waits ${s.waitMin} min` : ""}</div>
                        <div className="xs muted">{miles(s.legKm)} miles from the last stop · battery {pct(s.socArrive)} → {pct(s.socLeave)}{s.assessment.usableKw ? ` · up to ${s.assessment.usableKw} kW` : ""} · {s.operator}</div>
                        {typeof r === "object" && r && <div className="xs" style={{ color: "var(--bad)" }} role="alert">{r.error}</div>}
                        {row && <button className="btn sm ghost" style={{ alignSelf: "flex-start" }} onClick={() => navigate("/bookings", { open: row.id })}>Open booking</button>}
                      </div>
                    </li>
                  );
                })}
                {plan.ok ? (
                  <li className="trip-end"><span className="trip-dot end" aria-hidden="true" /><div><b>Arrive {toName}</b><div className="xs muted">{fmtDay(plan.arriveAt, now)}, about {fmtTime(plan.arriveAt)} · battery {pct(plan.arriveSoc)}</div></div></li>
                ) : (
                  <li className="trip-end"><span className="trip-dot bad" aria-hidden="true" /><div><b>Can't reach {toName}</b><div className="xs" style={{ color: "var(--bad)" }}>{plan.problem}</div></div></li>
                )}
              </ol>
              {plan.ok && (clash || tight) && !booking && <div className="trip-clash"><ClashNote clash={clash} tight={tight} /></div>}
              {plan.ok && plan.stops.length > 0 && vehicle && (
                <div className="trip-foot">
                  <Plate plate={vehicle.plate} size="sm" />
                  <span className="grow small muted">{allBooked ? "Every stop is requested. Operators confirm each one." : `Requests ${plan.stops.length} ${plan.stops.length === 1 ? "booking" : "bookings"} at the times shown.`}</span>
                  <button className="btn primary" disabled={booking || allBooked} onClick={() => void bookAll()}>
                    {booking ? <Spinner /> : <Icon name="book" size="sm" />}{allBooked ? "All booked" : booked.some((x) => typeof x === "object") ? "Retry the rest" : clash || tight ? "Book anyway" : `Book ${plan.stops.length === 1 ? "this stop" : `all ${plan.stops.length} stops`}`}
                  </button>
                </div>
              )}
              {plan.ok && plan.stops.length === 0 && <p className="small muted trip-foot">No charging needed: the truck gets there on its own battery.</p>}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

/** "4.0 m high, 16.5 m long, 44 t" from what's known about the truck. */
function sizeWords(v: { height_cm: number | null; length_cm: number | null; gross_weight_kg: number | null; dangerous_goods: boolean } | null): string {
  if (!v) return "";
  return [v.height_cm ? `${(v.height_cm / 100).toFixed(1)} m high` : "", v.length_cm ? `${(v.length_cm / 100).toFixed(1)} m long` : "", v.gross_weight_kg ? `${Math.round(v.gross_weight_kg / 1000)} t` : "", v.dangerous_goods ? "dangerous goods" : ""].filter(Boolean).join(", ");
}

/** A From or To box: type a town (suggested from the list), a postcode or a place name. Says which
 *  place it found, or why it couldn't. */
function PlaceField({ label, text, onText, at }: { label: string; text: string; onText(v: string): void; at: { place: { name: string; found?: boolean } | null; note: string | null; loading: boolean } }) {
  const hint = at.loading ? "Finding…" : at.place?.found ? at.place.name : at.note ? null : "A town, postcode or place";
  return (
    <Field label={label} hint={hint ?? undefined} error={!at.loading && !at.place && at.note ? at.note : undefined}>{(id) => (
      <input id={id} className="input" list="trip-places" value={text} onChange={(e) => onText(e.target.value)} autoComplete="off" spellCheck={false} maxLength={100} placeholder="Town, postcode or place" />
    )}</Field>
  );
}
