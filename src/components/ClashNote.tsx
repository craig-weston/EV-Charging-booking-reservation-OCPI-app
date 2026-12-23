// "This truck is already booked then": shown before a second booking at the same time is sent.
import type { BookingRow } from "../../shared/model";
import { findLocation, operatorFor, shortSiteName } from "../app/network";
import { DEFAULT_TZ, fmtDay, fmtRange } from "../app/format";
import { href } from "../app/router";
import { useApp } from "../app/state";
import { Icon } from "../ui/ui";

export function ClashNote({ clash, server }: { clash: BookingRow | undefined; server?: string | null }) {
  const { network, now } = useApp();
  if (!clash && !server) return null;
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
