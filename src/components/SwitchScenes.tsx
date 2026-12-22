// The Switch planner's animated scenes: five years on the road, a night at the depot, a day's driving.
// Every number comes from shared/switchplan.ts for the moment shown. They play once when first seen,
// can be paused or dragged, and start on the finished picture for people who ask for less motion.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { cashStory, dayLegs, depotPlan, nightAt, type CostPlan, type PlanInputs } from "../../shared/switchplan";
import { fmtKw } from "../app/format";
import { Icon, Seg, Switch } from "../ui/ui";
import { useOnScreen, useReducedMotion } from "./art/ChargeStory";
import { TruckArt, truckWidth } from "./art/TruckArt";

const N0 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const gbp = (n: number) => `£${N0.format(Math.abs(Math.round(n / 100) * 100))}`;
const vars = (v: Record<string, string | number>) => v as CSSProperties;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };

interface Player { p: number; playing: boolean; toggle(): void; seek(p: number): void }
/** A clock from 0 to 1 that runs once, only while the scene is on screen. */
function usePlayer(ref: RefObject<HTMLElement | null>, ms: number): Player {
  const reduce = useReducedMotion(), seen = useOnScreen(ref);
  const [p, setP] = useState(reduce ? 1 : 0);
  const [on, setOn] = useState(!reduce);
  useEffect(() => { if (reduce) { setOn(false); setP(1); } }, [reduce]);
  const run = on && seen;
  useEffect(() => {
    if (!run) return;
    let frame = 0, last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;
      setP((x) => Math.min(1, x + dt / ms));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [run, ms]);
  useEffect(() => { if (p >= 1) setOn(false); }, [p]);
  return {
    p, playing: on,
    toggle: () => { if (!on && p >= 1) setP(0); setOn(!on); },
    seek: (x) => { setOn(false); setP(x); },
  };
}

function Controls({ player, label, now, children }: { player: Player; label: string; now: string; children?: ReactNode }) {
  return (
    <div className="sc-controls">
      <button type="button" className="btn sm" onClick={player.toggle}>
        <Icon name={player.playing ? "pause" : "play"} size="sm" />{player.playing ? "Pause" : player.p >= 1 ? "Play again" : "Play"}
      </button>
      <input type="range" min={0} max={1000} value={Math.round(player.p * 1000)} aria-label={label} aria-valuetext={now} onChange={(e) => player.seek(Number(e.target.value) / 1000)} />
      {children}
    </div>
  );
}

const SELL = 0.84; // the drive ends here, then the trucks are sold

/** Two lanes, your diesel against electric. Whichever has cost less so far is in front. */
export function CostRace({ i, c }: { i: PlanInputs; c: CostPlan }) {
  const ref = useRef<HTMLElement>(null);
  const player = usePlayer(ref, 15_000);
  const [inside, setInside] = useState(false);
  const story = useMemo(() => cashStory(i, c), [i, c]);
  const { p } = player;
  const drive = Math.min(1, p / SELL), sold = ease((p - SELL - 0.03) / 0.09), years = drive * i.years;
  const paid = story.at(years);
  const cost = { diesel: mix(paid.diesel, story.end.diesel, sold), electric: mix(paid.electric, story.end.electric, sold) };
  const gapAt = (x: { diesel: number; electric: number }) => x.diesel - x.electric; // positive: electric is ahead
  const scale = Math.max(Math.abs(gapAt(story.at(0))), Math.abs(gapAt(story.at(i.years))), Math.abs(gapAt(story.end)), 1);
  const lead = gapAt(cost) / scale;
  const months = Math.floor(years * 12 + 1e-6), first = gapAt(story.at(0)), now = gapAt(cost);
  const when = p >= SELL ? (sold > 0.5 ? "Sold" : `After ${i.years} ${i.years === 1 ? "year" : "years"}`) : `Year ${Math.floor(months / 12) + 1}, month ${(months % 12) + 1}`;
  const dieselName = i.old_truck ? "Your truck" : "New diesel";
  const tell = p >= SELL + 0.03
    ? <>The trucks are sold and the chargers have life left. Electric ends up <b>{gbp(now)} {now >= 0 ? "cheaper" : "dearer"}</b>.</>
    : drive < 0.14 ? <>Day one. Electric costs <b>{gbp(first)} {first <= 0 ? "more" : "less"}</b> to get going, with its share of the chargers and grid.</>
    : story.crosses !== null && years >= story.crosses && story.crosses > 0 ? <>Electric has now <b>cost less in total</b>, before anything is sold.</>
    : story.yearly_gain >= 0 ? <>Electric costs less to run, so it claws back <b>{gbp(story.yearly_gain)} a year</b>.</>
    : <>On these figures electric costs <b>{gbp(story.yearly_gain)} a year more</b> to run.</>;
  const px = drive * 5200, moving = player.playing && drive < 1;
  const lane = (electric: boolean) => (
    <div className="sc-lane">
      <div className="sc-truck" style={vars({ "--x": 0.5 + (electric ? 1 : -1) * lead * 0.46, "--w": truckWidth(i.truck) / 360 })}>
        <TruckArt truck={i.truck} electric={electric} turn={(px / 82) * 360} inside={inside} moving={moving} level={1 - ((years * 9) % 1) * 0.8} />
      </div>
    </div>
  );
  const max = Math.max(cost.diesel, cost.electric, 1);
  const score = (name: string, k: "diesel" | "electric") => (
    <div className={`sc-score ${k}`}>
      <span className="sc-name">{name}</span>
      <b>{gbp(cost[k])}</b>
      <span className="sc-meter"><i style={{ width: `${(cost[k] / max) * 100}%` }} /></span>
      <span className="xs">{k === "diesel" ? "Fuel" : "Electricity"} {gbp(c[k].energy * drive)}</span>
    </div>
  );
  return (
    <section className="panel section sc" ref={ref} aria-labelledby="sc-race">
      <div className="panel-head"><h2 id="sc-race">{i.old_truck ? "Electric against your truck" : "Electric against diesel"}</h2><span className="right xs muted">Cost so far, per truck</span></div>
      <div className="sc-stage" role="img" aria-label={`Two trucks on a road. Over ${i.years} years the diesel costs ${gbp(c.diesel.total)} and the electric truck ${gbp(c.electric.total)}, so electric is ${gbp(c.saving)} ${c.saving >= 0 ? "cheaper" : "dearer"}.`} style={vars({ "--px": `${-px}px`, "--px2": `${-px * 0.12}px`, "--px3": `${-px * 0.04}px` })}>
        <div className="sc-scores">{score(dieselName, "diesel")}<div className="sc-when">{when}</div>{score("Electric", "electric")}</div>
        <div className="sc-sky"><i className="far" /><i className="near" /></div>
        <div className="sc-road">{lane(false)}{lane(true)}</div>
      </div>
      <p className="sc-tell">{tell}</p>
      <Controls player={player} label="Time" now={`${when}. Diesel ${gbp(cost.diesel)}, electric ${gbp(cost.electric)}`}>
        <Switch checked={inside} onChange={setInside}>Look inside</Switch>
      </Controls>
      {inside && (
        <div className="sc-inside small">
          <div className="d"><b>Diesel</b><span>Engine, clutch and gearbox, a driveshaft to the back axle, a fuel tank and an exhaust to clean up. Oil, filters and AdBlue to keep on top of.</span></div>
          <div className="e"><b>Electric</b><span>Batteries on the frame, with motors driving the back axle. No engine oil, clutch, AdBlue or exhaust, and slowing down puts energy back in the battery.</span></div>
        </div>
      )}
      <p className="xs muted sc-foot">The truck in front has cost less so far.{i.old_truck ? " Your truck's cost starts at what you could sell it for today." : ""}</p>
    </section>
  );
}

const BAYS = 8;
const clock = (h: number) => { const m = Math.floor((((h % 24) + 24) % 24) * 12 + 1e-6) * 5; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

/** The depot from when the trucks get back to when they leave. */
export function DepotNight({ i }: { i: PlanInputs }) {
  const ref = useRef<HTMLElement>(null);
  const player = usePlayer(ref, 11_000);
  const [mode, setMode] = useState<"flat_out" | "shared">("shared");
  const d = useMemo(() => depotPlan(i), [i]);
  const h = player.p * d.hours, n = nightAt(i, mode, h, d), over = n.kw > i.spare_kw + 1e-6;
  const max = Math.max(d.flat_out_kw, i.spare_kw, 1) * 1.05, shown = Math.min(BAYS, i.trucks);
  const end = nightAt(i, mode, d.hours, d), peak = mode === "flat_out" ? d.flat_out_kw : Math.min(d.shared_kw, d.flat_out_kw);
  return (
    <section className="panel section sc" ref={ref} aria-labelledby="sc-night">
      <div className="panel-head"><h2 id="sc-night">Watch the night</h2>
        <div className="right"><Seg label="How the chargers run" value={mode} onChange={(m) => { setMode(m); }} options={[{ value: "shared", label: "Sharing" }, { value: "flat_out", label: "Flat out" }]} /></div>
      </div>
      <div className="sc-stage night" role="img" aria-label={`${i.trucks} ${i.trucks === 1 ? "truck" : "trucks"} charging overnight. The site draws up to ${fmtKw(Math.ceil(peak))} against ${fmtKw(i.spare_kw)} spare, and batteries reach ${N0.format(end.level * 100)}% by ${clock(i.leave)}.`}>
        <div className="sc-nighthead">
          <b className="sc-clock">{clock(i.arrive + h)}</b>
          <div className={`sc-grid ${over ? "over" : ""}`}>
            <span className="xs">Site power <b>{fmtKw(Math.ceil(n.kw))}</b></span>
            <span className="sc-gtrack"><i style={{ width: `${(n.kw / max) * 100}%` }} /><em style={{ left: `${(i.spare_kw / max) * 100}%` }} /></span>
            <span className="xs">{over ? `${fmtKw(Math.ceil(n.kw - i.spare_kw))} more than your spare supply` : `Spare supply ${fmtKw(i.spare_kw)}`}</span>
          </div>
        </div>
        <div className="sc-bays" style={vars({ "--n": shown, "--m": Math.min(4, shown) })}>
          {Array.from({ length: shown }, (_, k) => (
            <div key={k} className={`sc-bay ${n.kw > 0 ? "on" : ""} ${n.done ? "done" : ""}`}>
              <svg viewBox="0 0 84 112" aria-hidden="true" focusable="false">
                <rect className="post" x="66" y="42" width="13" height="58" rx="3" /><rect className="lamp" x="69" y="47" width="7" height="5" rx="1.5" />
                <path className="cord" d="M70 66C62 96 60 88 52 84" /><path className="flow" d="M70 66C62 96 60 88 52 84" />
                <rect className="cabf" x="8" y="12" width="46" height="80" rx="7" /><path className="glassf" d="M13 24q0-5 5-5h26q5 0 5 5v19H13z" />
                <rect className="battf" x="16" y="50" width="30" height="24" rx="3" />
                <rect className="fillf" x="18" y={52 + 20 * (1 - n.level)} width="26" height={20 * n.level} rx="1.5" />
                <path className="lightf" d="M12 82h8M42 82h8" /><rect className="tyref" x="11" y="92" width="10" height="10" rx="2" /><rect className="tyref" x="41" y="92" width="10" height="10" rx="2" />
              </svg>
              <b>{N0.format(n.level * 100)}%</b>
            </div>
          ))}
        </div>
        {i.trucks > shown && <span className="sc-more xs">and {N0.format(i.trucks - shown)} more the same</span>}
      </div>
      <Controls player={player} label="Time of night" now={`${clock(i.arrive + h)}. Site power ${fmtKw(Math.ceil(n.kw))}, batteries ${N0.format(n.level * 100)}%`} />
    </section>
  );
}

/** One truck's day: the battery drains with the miles, with a charging stop if the day needs one. */
export function DayDrive({ i }: { i: PlanInputs }) {
  const ref = useRef<HTMLElement>(null);
  const player = usePlayer(ref, 11_000);
  const [winter, setWinter] = useState(false);
  const legs = useMemo(() => dayLegs(i, winter), [i, winter]);
  // Give each charging stop a visible slice of the clip, whatever the miles.
  const weights = legs.map((l) => (l.kind === "drive" ? l.miles / i.miles_per_day : 0.16)), total = weights.reduce((a, b) => a + b, 0);
  let left = player.p * total, miles = 0, level = 1, charging = false;
  const stops: number[] = [];
  let along = 0;
  legs.forEach((l) => { if (l.kind === "charge") stops.push(along); along += l.miles; });
  for (let k = 0; k < legs.length; k++) {
    const part = Math.min(1, left / weights[k]), l = legs[k];
    miles += l.miles * part; level = mix(l.from, l.to, part); charging = l.kind === "charge" && part < 1;
    left -= weights[k];
    if (part < 1 || left <= 0) break;
  }
  const frac = Math.min(1, miles / i.miles_per_day), px = frac * 4200, kwh = legs.filter((l) => l.kind === "charge").reduce((n, l) => n + l.kwh, 0);
  const endLevel = legs[legs.length - 1]?.to ?? 1;
  const now = charging ? "Charging on the road" : frac >= 1 ? "Back at the depot" : "Driving";
  return (
    <section className="panel section sc" ref={ref} aria-labelledby="sc-day">
      <div className="panel-head"><h2 id="sc-day">Drive your day</h2>
        <div className="right"><Seg label="Weather" value={winter ? "winter" : "normal"} onChange={(w) => setWinter(w === "winter")} options={[{ value: "normal", label: "Normal day" }, { value: "winter", label: "Cold day" }]} /></div>
      </div>
      <div className={`sc-stage day ${winter ? "winter" : ""} ${player.playing ? "run" : ""}`} role="img"
        aria-label={`An electric truck driving ${N0.format(i.miles_per_day)} miles on a ${winter ? "cold" : "normal"} day. ${stops.length ? `It stops ${stops.length === 1 ? "once" : `${stops.length} times`} to add ${N0.format(kwh)} kWh` : "It needs no charging on the road"} and gets back with ${N0.format(endLevel * 100)}% battery.`}
        style={vars({ "--px": `${-px}px`, "--px2": `${-px * 0.12}px`, "--px3": `${-px * 0.04}px` })}>
        <div className="sc-dayhead">
          <div><b>{N0.format(miles)}</b><span className="xs">of {N0.format(i.miles_per_day)} miles</span></div>
          <div className="sc-when">{now}</div>
          <div className={`sc-batt ${level < 0.25 ? "low" : ""}`}><b>{N0.format(level * 100)}%</b><span className="cell"><i style={{ width: `${level * 100}%` }} /></span></div>
        </div>
        <div className="sc-sky"><i className="far" /><i className="near" />{winter && <i className="snow" />}</div>
        <div className="sc-road one">
          <div className="sc-lane">
            <div className={`sc-charger ${charging ? "on" : ""}`}><Icon name="zap" size="sm" /></div>
            <div className="sc-truck" style={vars({ "--x": 0.42, "--w": truckWidth(i.truck) / 360 })}>
              <TruckArt truck={i.truck} electric turn={(px / 82) * 360} level={level} moving={player.playing && !charging && frac < 1} />
            </div>
          </div>
        </div>
        <div className="sc-route"><i style={{ width: `${frac * 100}%` }} />{stops.map((m) => <em key={m} style={{ left: `${(m / i.miles_per_day) * 100}%` }}><Icon name="zap" size="sm" /></em>)}</div>
      </div>
      <Controls player={player} label="Miles driven" now={`${N0.format(miles)} miles, battery ${N0.format(level * 100)}%. ${now}`} />
    </section>
  );
}
