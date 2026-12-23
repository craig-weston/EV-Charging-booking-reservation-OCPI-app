# Booking rules

What happens to a booking from the moment it's made: how long it's held, how late a truck can be, when
it can be changed or cancelled, and who pays.

**The short version**

- **The operator sets the rules, not this app.** Times and fees differ by site. You see them before you
  book, and they're stored with the booking.
- **This app never cancels a booking by itself.** Only your fleet or the operator can.
- **A late truck's bay is held for a set time after the slot starts**, often 20 to 45 minutes at our
  simulated sites. After that the operator can release it and charge a no-show fee.
- **You can cancel at any time before the truck checks in.** It's free until the operator's deadline, and
  may cost a fee after it.

## A booking's timeline

For a slot from 13:00 to 13:45 on the most common simulated terms:

| When | What it means | Rule |
| --- | --- | --- |
| 11:00 | Last moment to cancel for free | 120 minutes before |
| 12:00 | Last moment to ask for a new time | 60 minutes before |
| 12:40 | The truck may arrive and start | 20 minutes early |
| **13:00** | **The slot starts** | |
| 13:20 | If it hasn't arrived, the bay can be released: **no-show** | 20 minutes after |
| **13:45** | **The slot ends** | |
| 13:55 | The truck must have left. Overstay may be charged after this | 10 minutes of grace |

A real operator's times will be different. The app shows the actual clock times for each booking on the
Book screen, in the booking's details and, for the driver, on the pass.

## Booking

- **You can book any free time the operator publishes**, from now onwards. The start must fall on the
  site's steps, usually every 15 minutes, and the length must be between its minimum and maximum.
- **The truck must fit.** Connector, height, length, width, weight and dangerous goods are checked first.
- **The operator decides.** The booking is **Pending** until it answers, usually within seconds. The bay
  isn't yours until it says **Reserved**.
- **No answer?** If the operator can't be reached within 15 seconds, the booking is marked **Failed**. If
  its confirmation turns up later, the booking is updated to match, so check before booking elsewhere.
  If the operator receives the request but never decides, the booking stays Pending. There's no
  automatic time limit, and you can cancel it.
- **One truck, two places.** If the truck already has a booking at that time, the app warns you and shows
  which one. You can still go ahead, for example to hold a spare while you decide. You'd be liable for
  both, and an operator may refuse.
- **Time to get there.** The app also warns you if the truck probably can't drive from its last booking, or
  to its next one, in time. You can still book. It's an estimate: the straight line plus 20%, at 70 km/h
  (about 43 mph), and it only speaks up if the truck would be 10 minutes late or more. It doesn't count
  driver breaks, traffic, or a truck held up at its last stop.

## Changing the time

- Only a **Reserved** booking can be changed, until the operator's change deadline. Some operators don't
  allow changes at all.
- **You keep the old slot until the new one is accepted.** If the operator says no, nothing changes.
- One request at a time: wait for the answer before asking again.
- Past the deadline, cancel and book again. The cancellation rules below apply.

The driver and the notes can be changed whenever you like. The operator isn't involved.

## Cancelling

**If your fleet cancels**

- Allowed while the booking is Pending or Reserved. Once the truck has checked in, it's too late.
- Free until the operator's deadline. After that, the operator may charge its late cancellation fee. The
  app shows the fee before you confirm.
- You can give a reason: delayed by traffic, vehicle breakdown, or none. A reason doesn't waive the fee;
  that's for the operator to decide.
- The booking is cancelled when the operator confirms. If it can't be reached, the booking stands and you
  can try again.

**If the operator cancels**

- It can do so at any time, for example for a power cut, a charger fault or a blocked bay. The reason is
  shown.
- The app suggests up to three free bays the truck fits, nearby and within three hours of the original
  time, to book in one tap. It doesn't rebook
  without you.
- Any refund or compensation is between you and the operator, under its terms.

## Arriving early or late

| The truck arrives… | What happens |
| --- | --- |
| Before the early arrival time | It isn't matched to the booking yet, so it's treated as [having no booking](#charging-without-a-booking) |
| Within the early arrival time | It can start. The slot still ends when booked |
| Late, but before the bay is released | It can charge. The slot isn't extended |
| After the bay is released | The booking is a no-show. Treated as having no booking |

**Running late?** Before the change deadline, ask for a new time. After it, phone the site. The
driver's pass has the site's number, if the operator gave one, and your fleet desk's. The app has no way to tell the
operator a truck is on its way.

**No-shows are marked by the operator.** When it does, the status changes to No-show, your systems are told
and any fee follows the operator's terms. If the operator doesn't publish a release time, the app shows
none, and the site's own terms apply.

## Finishing and overstaying

- Charging stops when the truck unplugs, the battery is full or the operator ends it.
- The truck should leave by the end of the slot, plus any grace time. An operator may charge for each
  minute after that. The app shows the price but doesn't police it or move the truck.
- Arriving late doesn't move the end of the slot. Another truck may be booked straight after.

## Fees

All fees are set and charged by the operator. The app shows them from the operator's published tariff.

| Fee | When |
| --- | --- |
| Booking fee | For the slot: a fixed amount, an hourly amount or both |
| Late cancellation | You cancel after the free deadline |
| No-show | The truck doesn't arrive before the bay is released |
| Overstay | The truck is still there after the slot and any grace time |
| Energy | What the truck uses, at the site's price |

If an operator hasn't published a fee, the app can't show one. Check the operator's terms, which are
linked from the booking.

## Charging without a booking

Fleet owners decide in Settings whether trucks may charge without one.

- **Allowed:** the truck can charge if a bay is free.
- **Not allowed:** the charger is told "No booking for this vehicle here", and charging doesn't start.

## Who gets told

| What happened | Your systems ([webhook](webhooks.md)) | The driver, if messages are on |
| --- | --- | --- |
| Confirmed | `booking.confirmed` | Text or WhatsApp with the pass |
| New time accepted | `booking.changed` | Told the new time |
| Declined | `booking.declined` | |
| Cancelled by either side | `booking.cancelled` | Told not to go |
| No-show | `booking.no_show` | |
| Charging starts, ends | `charging.started`, `charging.completed` | |

## What each status means

| Status | Means | Can become |
| --- | --- | --- |
| Pending | Sent, waiting for the operator | Reserved, Rejected, Failed, Cancelled |
| Reserved | The bay is held | Checked in, Cancelled, No-show |
| Checked in, Charging, Completed | The truck arrived (`FULFILLED` in the API) | |
| Rejected | The operator said no | |
| Failed | The operator couldn't be reached | Reserved, if a late confirmation arrives |
| Cancelled | By your fleet or the operator | |
| No-show | Released: the truck didn't arrive in time | |

## The simulated operators' rules

These are made up, so you can see how rules differ. They're used in the demo and the sandbox.

| Site | Change until | Free to cancel until | Arrive early by | Held after start | Grace at the end | Length | Late cancel | No-show |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| VoltHaul Daventry DIRFT | 60 | 120 | 20 | 20 | 10 | 30–120 | £15 | £35 |
| VoltHaul Magna Park | 60 | 120 | 20 | 20 | 10 | 30–120 | £15 | £35 |
| VoltHaul South Mimms | 60 | 120 | 20 | 20 | 10 | 30–120 | £15 | £40 |
| VoltHaul Felixstowe Port | 60 | 120 | 20 | 20 | 10 | 30–120 | £15 | £35 |
| VoltHaul Eurocentral | 60 | 120 | 20 | 20 | 10 | 30–120 | £15 | £35 |
| Kestrel Lymm Interchange | 30 | 60 | 30 | 30 | 10 | 30–180 | £10 | £30 |
| Kestrel Doncaster iPort | 30 | 60 | 20 | 30 | 10 | 30–120 | £10 | £30 |
| Kestrel Avonmouth | 30 | 60 | 20 | 20 | 10 | 30–120 | £10 | £30 |
| Kestrel Carlisle Kingstown | 30 | 60 | 20 | 20 | 10 | 30–120 | £10 | £30 |
| Kestrel Wakefield Europort | 30 | 60 | 20 | 20 | 10 | 30–120 | £10 | £30 |
| Brackmills depot (Ridgeway Logistics) | 180 | 240 | 15 | 45 | 0 | 120–600 | £10 | £25 |
| West Thurrock depot (Estuary Freight) | 180 | 240 | 20 | 20 | 10 | 60–480 | £10 | £25 |

Times are in minutes. The first three count back from the start of the slot. Fees exclude VAT.

## For operators: choosing your rules

You publish these in `booking_terms` on each `BookingLocation`, in OCPI's Bookings module. This app reads
them from there and enforces only the ones marked below; the rest are yours.

| Rule | OCPI field | If you leave it out | Enforced by this app |
| --- | --- | --- | --- |
| Change deadline | `change_until_minutes`, `change_not_allowed` | Changes allowed until the start | Yes |
| Free cancellation | `cancel_until_minutes` | Free until the start | Shown |
| Early arrival | `early_start_allowed`, `early_start_time` | No early arrival | Yes, when you ask us to authorise the truck |
| Release a late truck's bay | `noshow_timeout` | No time is shown | Shown. You send `NO_SHOW` |
| Grace at the end | `late_stop_allowed`, `late_stop_time` | None | Shown |
| Shortest and longest booking | `min_booking_duration`, `max_booking_duration` | One step; 240 minutes | Yes |
| Start times | `timeslot_increment` on the calendar | Every 15 minutes | Yes |
| One truck in two bookings | `overlapping_bookings_allowed` | | Not read. We warn the planner about any overlap |
| Your full terms | `booking_terms` (a link) | No link is shown | |

Fees go in a tariff linked to the bookable bay, with the `booking` restriction set to `BOOKING`,
`BOOKING_CANCELLATION_FEES`, `BOOKING_EXPIRES` (no-show) or `BOOKING_OVERTIME`.

Things to think about:

- **Trucks get delayed.** A driver's 45-minute break and motorway traffic are hard to plan to the minute.
  A short hold time means more no-shows and more arguments at the gate.
- **Put a gap between slots** if you give grace at the end, so the next truck isn't kept waiting.
- **Make the change deadline later than the free cancellation deadline.** Fleets then have a reason to
  move a booking rather than drop it.
- **Release bays promptly.** Send `NO_SHOW`, then the updated calendar, so someone else can book.

To check your rules arrive as you expect, use the [operator test plan](operator-testing.md).

---

This page describes how the software behaves. The contract for each booking is the operator's booking
terms.
