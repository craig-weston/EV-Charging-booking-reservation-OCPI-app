// "This truck is already booked then", or "it can't get there in time": shown before a booking is sent.
import type { BookingRow } from "../../shared/model";
import type { TightDrive } from "../../shared/booking/overlap";
import { findLocation, operatorFor, shortSiteName } from "../app/network";
import { DEFAULT_TZ, fmtDay, fmtDuration, fmtRange, fmtTime } from "../app/format";
import { href } from "../app/router";
import { useApp } from "../app/state";
import { Icon } from "../ui/ui";

export function ClashNote({ clash, server, tight }: { clash: BookingRow | undefined; server?: string | null; tight?: TightDrive<BookingRow> | null }) {
  const { network, now } = useApp();
  if (!clash && !server) return tight ? <TightNote t={tight} /> : null;
  const loc = clash ? findLocation(network, clash.cpo_country_code, clash.cpo_party_id, clash.location_id) : null;
  const tz = loc?.time_zone ?? DEFAULT_TZ;
  return (
    <div className="callout clash" role="alert">
      <Icon name="alert" size="sm" />
      <div>
        {clash ? (
          <>
            <b>{clash.plate} is already booked then.</b> {fmtDay(clash.start_at, now, tz)}, {fmtRange(clash.start_at, clash.end_at, tz)}{loc ? ` at ${shortSiteName(loc, operatorFor(network, clash.cpo_country_code, clash.cpo_party_id, loc))}` : ""}.
            {" "}It can only be in one place, so you may pay a no-show or cancellation fee for the other. <a href={href("/bookings", { open: clash.id })}>See that booking</a>
          </>
        ) : server}
      </div>
    </div>
  );
}

function TightNote({ t }: { t: TightDrive<BookingRow> }) {
  const { network } = useApp();
  const b = t.booking;
  const loc = findLocation(network, b.cpo_country_code, b.cpo_party_id, b.location_id);
  const tz = loc?.time_zone ?? DEFAULT_TZ;
  const site = loc ? shortSiteName(loc, operatorFor(network, b.cpo_country_code, b.cpo_party_id, loc)) : "another site";
  return (
    <div className="callout clash" role="alert">
      <Icon name="alert" size="sm" />
      <div>
        <b>{b.plate} may not get there in time.</b> {t.other === "before"
          ? <>It's booked at {site} until {fmtTime(b.end_at, tz)}.</>
          : <>It's booked next at {site} from {fmtTime(b.start_at, tz)}.</>}
        {" "}That's about {Math.round(t.km * 0.621371)} miles away, roughly {fmtDuration(Math.max(15, Math.round(t.drive_minutes / 15) * 15))} by lorry, and there {t.gap_minutes < 1 ? "is no time" : t.gap_minutes === 1 ? "is 1 min" : t.gap_minutes < 60 ? `are ${t.gap_minutes} min` : `is ${fmtDuration(t.gap_minutes)}`} between them. This is an estimate.
        {" "}<a href={href("/bookings", { open: b.id })}>See that booking</a>
      </div>
    </div>
  );
}
