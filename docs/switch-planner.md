# Switch planner

The Switch planner (`#/switch`) helps a fleet decide whether a group of diesel HGVs should go electric.
It works without an account, so it can be linked from articles and emails. Signed in, it starts from the
most common HGV in the fleet and how many there are.

It has three views and a checklist:

- **Cost:** total cost of ownership per truck, pence per mile, extra money up front, break-even diesel
  price, electricity price and miles a day, and how far one changed assumption moves the answer.
- **Depot power:** the power needed if every charger runs flat out, against sharing it through the night,
  compared with the site's spare supply. It also writes a first message to the network operator.
- **Range and load:** miles on one charge in normal and winter weather, any charging needed on the road,
  and the extra trips caused by lost payload.
- **Before you order:** cost, power, range, payload and depot lease, each marked fine, check or sort first.

The sums are pure functions in `shared/switchplan.ts`, tested in `tests/switchplan.test.ts`. Inputs are
kept in the browser. **Copy link** puts only the changed figures in the address.

## The scenes

Each view opens with an animated scene (`src/components/SwitchScenes.tsx`, trucks in
`src/components/art/TruckArt.tsx`). They only show numbers from `shared/switchplan.ts`:

- **Cost:** two trucks on a road. The one in front has cost less so far. `cashStory` lays the costs out in
  the order they're paid: price and chargers on day one, running costs through the years, then resale.
- **Depot power:** the site's power and every battery through the night, sharing or flat out (`nightAt`).
- **Range:** the battery through the day, with any charging stops, normal or cold (`dayLegs`).

They play once when first on screen, can be paused or dragged, pause in a hidden tab, and start on the
finished picture when the device asks for reduced motion.

**Compare with the trucks I have** swaps the new diesel's price for what the current truck is worth today.
It starts at 35% of a new one's price, the same as the resale assumption.

## How the cost is worked out

Per truck, over the years kept, GBP ex VAT. Driver wages are left out of both sides.

| Line | Sum |
| --- | --- |
| Truck | price − grant − resale value |
| Finance | average of the starting cost and end value × rate × years |
| Fuel | diesel: miles ÷ mpg × 4.546 × price; electric: miles × kWh per mile × blended price |
| Depot electricity | bought at the meter, so 10% charging losses are added |
| Public share | your own figure, or the miles the battery can't cover |
| Chargers and grid | cost per truck × years kept ÷ charger life, plus finance |
| Extra trips | only if loads hit the weight limit: energy, maintenance and driver for the extra miles |

A gap under 10% of the diesel cost is shown as too close to call, because resale value alone can move
the answer by more than that.

## Starting figures

The sources are in `SOURCES` in `shared/switchplan.ts` and on the page. The least certain are resale
values, rigid truck prices and payloads, and the £50,000 grid placeholder. Insurance is left out.
Check the grant bands, vehicle tax and energy prices every few months.
