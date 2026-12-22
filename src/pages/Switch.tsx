// Switch planner (#/switch): should these diesel trucks go electric? Cost of ownership, depot power,
// range and payload, and what to sort out before ordering. Works without an account, so the page can
// be shared; signed in, it starts from the fleet's own trucks. The sums are in shared/switchplan.ts.
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import type { AppConfig, Vehicle } from "../../shared/model";
import {
  CLASSES, CLASS_IDS, SOURCES, TOPUP_KW, breakEven, checks, cleanPlan, costPlan, defaultsFor, depotPlan, loadPlan, networkOperatorMessage,
  planCsv, planToParams, publicShare, rangePlan, whatIfs, withOldTruck, withTruck, type CheckState, type CostSide, type PlanInputs, type TruckClass,
} from "../../shared/switchplan";
import { MoreList, MoreRow, usePrintOpensRows } from "../components/More";
import { CostRace, DayDrive, DepotNight } from "../components/SwitchScenes";
import { applyBrand } from "../app/brand";
import { saveFile } from "../app/download";
import { fmtDuration, fmtKw } from "../app/format";
import { href, parseHash } from "../app/router";
import { useApp } from "../app/state";
import { LegalFooter } from "../legal/LegalPage";
import { BrandMark, Icon, Seg, Switch, copyText } from "../ui/ui";

type Tab = "cost" | "power" | "range";
const STORE = "depotcharge.switch.v1";
const N0 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const N1 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
/** Estimates are shown to the nearest £100: anything finer would look more certain than it is. */
const gbp = (n: number) => `${Math.round(n / 100) < 0 ? "−" : ""}£${N0.format(Math.abs(Math.round(n / 100) * 100))}`;

/** The fleet's most common HGV and how many there are, as a starting point. */
export function startFromFleet(vehicles: Vehicle[]): Partial<PlanInputs> {
  const count = new Map<TruckClass, number>();
  for (const v of vehicles) {
    if (!v.active) continue;
    const kg = v.gross_weight_kg ?? 0;
    const c: TruckClass | null = v.vehicle_type === "SEMI_TRACTOR" || v.vehicle_type === "TRUCK_WITH_TRAILER" ? (kg > 0 && kg <= 42_000 ? "artic40" : "artic44")
      : v.vehicle_type === "RIGID" ? (kg > 0 && kg <= 18_000 ? "rigid18" : "rigid26") : null;
    if (c) count.set(c, (count.get(c) ?? 0) + 1);
  }
  const top = [...count].sort((a, b) => b[1] - a[1])[0];
  return top ? { truck: top[0], trucks: top[1] } : {};
}

function readStart(fallback: Partial<PlanInputs>): PlanInputs {
  const params = parseHash().params;
  if (params.has("truck")) return cleanPlan(Object.fromEntries(params));
  try {
    const saved = localStorage.getItem(STORE);
    if (saved) return cleanPlan(JSON.parse(saved));
  } catch { /* storage unavailable */ }
  return cleanPlan(fallback);
}

export function SwitchPage() {
  const { vehicles, toast } = useApp();
  const start = useMemo(() => startFromFleet(vehicles), [vehicles]);
  return <div className="page sw-page"><Planner start={start} say={toast} /></div>;
}

/** Without an account: the same planner in the public page frame. */
export function PublicSwitchPage({ config }: { config: AppConfig }) {
  useEffect(() => {
    applyBrand(config.brand);
    document.title = "Switch planner: electric or diesel HGVs?";
    window.scrollTo(0, 0);
  }, [config.brand]);
  return (
    <div className="legal ops">
      <header className="legal-head">
        <a href={href("/")} aria-label={`${config.brand.name} home`}><BrandMark brand={config.brand} /></a>
        <a className="btn ghost sm right" href="/map">Charging map</a>
        <a className="btn ghost sm" href={href("/")}>Sign in</a>
      </header>
      <main className="ops-main sw-page"><Planner start={{}} say={() => {}} /></main>
      <LegalFooter config={config} />
    </div>
  );
}

function Planner({ start, say }: { start: Partial<PlanInputs>; say(text: string, tone?: "info" | "bad"): void }) {
  const [i, setI] = useState<PlanInputs>(() => readStart(start));
  const [tab, setTab] = useState<Tab>("cost");
  const [copied, setCopied] = useState<"link" | "message" | null>(null);
  usePrintOpensRows();

  const set = (change: Partial<PlanInputs>) => setI((old) => {
    const next = cleanPlan({ ...old, ...change });
    try { localStorage.setItem(STORE, JSON.stringify(next)); } catch { /* this browser only */ }
    return next;
  });
  const num = (k: keyof PlanInputs, label: string, unit: string, hint?: ReactNode) =>
    <Num key={k} label={label} unit={unit} hint={hint} value={i[k] as number} onChange={(v) => set({ [k]: v })} />;
  const copy = async (what: "link" | "message", text: string) => {
    if (await copyText(text)) { setCopied(what); setTimeout(() => setCopied(null), 1800); }
  };
  const link = () => `${window.location.origin}${window.location.pathname}${href("/switch", planToParams(i))}`;
  const download = async () => {
    try { if ((await saveFile(`switch-planner-${i.truck}-${i.trucks}.csv`, planCsv(i), "text/csv")) === "saved") say("Estimate downloaded"); }
    catch (e) { say(e instanceof Error ? e.message : "Download failed", "bad"); }
  };

  const c = useMemo(() => costPlan(i), [i]);
  const list = useMemo(() => checks(i), [i]);
  const close = list[0].state === "warn";

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Switch planner</h1>
          <div className="sub">Compare electric trucks with diesel, and see what to sort out before you order.</div>
        </div>
        <div className="actions">
          <button className="btn" onClick={() => copy("link", link())}><Icon name={copied === "link" ? "check" : "link"} size="sm" />{copied === "link" ? "Link copied" : "Copy link"}</button>
          <button className="btn" onClick={download}><Icon name="download" size="sm" />Download CSV</button>
          <button className="btn" onClick={() => window.print()}><Icon name="fileText" size="sm" />Print</button>
        </div>
      </div>

      <section className="panel section" aria-labelledby="sw-op">
        <div className="panel-head"><h2 id="sw-op">Your operation</h2></div>
        <div className="sw-inputs">
          <div className="field sw-wide">
            <label htmlFor="sw-truck">Truck</label>
            <select id="sw-truck" className="select" value={i.truck} onChange={(e) => set(withTruck(i, e.target.value as TruckClass))}>
              {CLASS_IDS.map((t) => <option key={t} value={t}>{CLASSES[t].label}</option>)}
            </select>
          </div>
          {num("trucks", "How many", i.trucks === 1 ? "truck" : "trucks")}
          {num("miles_per_day", "Miles a day", "miles", "Each truck")}
          {num("days_per_year", "Days a year", "days")}
          {num("years", "Years you'd keep them", "years")}
        </div>
        <div className="sw-versus">
          <span className="small" id="sw-vs">Compare electric with</span>
          <Seg<"new" | "old"> label="Compare electric with" value={i.old_truck ? "old" : "new"} onChange={(v) => set(withOldTruck(i, v === "old"))} options={[{ value: "new", label: "A new diesel" }, { value: "old", label: i.trucks === 1 ? "The truck I have" : "The trucks I have" }]} />
        </div>
        {i.old_truck && (
          <div className="sw-inputs sw-old">
            {num("diesel_price", "Worth today, each", "£", "What you could sell one for")}
            {num("mpg", "What it does", "mpg")}
            {num("diesel_maint_ppm", "Maintenance", "p a mile", "Older trucks often cost more")}
            {num("diesel_resale_pct", "Resale when you're done", "% of that")}
          </div>
        )}
      </section>

      <div className="sw-tabs"><Seg<Tab> label="Show" value={tab} onChange={setTab} options={[{ value: "cost", label: "Cost" }, { value: "power", label: "Depot power" }, { value: "range", label: "Range and load" }]} /></div>

      {tab === "cost" && <CostTab i={i} c={c} close={close} num={num} set={set} />}
      {tab === "power" && <PowerTab i={i} num={num} set={set} copied={copied === "message"} onCopy={() => copy("message", networkOperatorMessage(i))} />}
      {tab === "range" && <RangeTab i={i} num={num} set={set} />}

      <section className="panel section" aria-labelledby="sw-checks">
        <div className="panel-head"><h2 id="sw-checks">Before you order</h2></div>
        <ul className="sw-checks">
          {list.map((k) => (
            <li key={k.id} className={k.state}>
              <Icon name={STATE[k.state].icon} size="sm" />
              <div><b>{k.title}</b><span className="sw-state">{STATE[k.state].word}</span><p>{k.text}</p></div>
            </li>
          ))}
        </ul>
        <div className="sw-inputs">{num("lease_years", "Years left on your depot lease", "years", "Own the site? Enter 100")}</div>
      </section>

      <MoreList label="About these figures">
        <MoreRow icon="info" title="Where the figures come from" summary="Sources for the starting figures, and which ones are our own assumptions">
          <ul className="sw-sources small">
            {SOURCES.map((s) => <li key={s.what}><b>{s.what}.</b> {s.text}{s.url && <> <a href={s.url} target="_blank" rel="noreferrer">{s.link}</a></>}</li>)}
          </ul>
          <button className="btn sm" onClick={() => set(defaultsFor(i.truck))}><Icon name="undo" size="sm" />Reset to the starting figures</button>
        </MoreRow>
      </MoreList>
      <p className="xs muted sw-note">An estimate to help you ask better questions, not a quote or financial advice. All prices exclude VAT. Driver wages are the same either way, so they're left out, apart from any extra trips. Your figures stay in this browser unless you share the link.</p>
    </>
  );
}

const STATE: Record<CheckState, { icon: "circleCheck" | "alert" | "circleX"; word: string }> = {
  ok: { icon: "circleCheck", word: "Looks fine" }, warn: { icon: "alert", word: "Check this" }, bad: { icon: "circleX", word: "Sort this first" },
};
type NumFn = (k: keyof PlanInputs, label: string, unit: string, hint?: ReactNode) => ReactNode;

const LINES: [keyof CostSide, string][] = [
  ["vehicle", "Truck, less resale value"], ["finance", "Finance"], ["energy", "Fuel or electricity"], ["maintenance", "Maintenance"],
  ["charging", "Chargers and grid"], ["tax", "Vehicle tax and HGV levy"], ["extra_trips", "Extra trips"],
];

function CostTab({ i, c, close, num, set }: { i: PlanInputs; c: ReturnType<typeof costPlan>; close: boolean; num: NumFn; set(x: Partial<PlanInputs>): void }) {
  const lines = LINES.filter(([k]) => c.electric[k] > 0 || c.diesel[k] > 0);
  const max = Math.max(...lines.flatMap(([k]) => [c.electric[k], c.diesel[k]]), 1);
  const be = useMemo(() => ({ diesel: breakEven(i, "diesel_ppl"), power: breakEven(i, "depot_ppkwh"), miles: breakEven(i, "miles_per_day") }), [i]);
  const swings = useMemo(() => whatIfs(i), [i]);
  const auto = i.public_pct === null;
  return (
    <>
      <section className="kpis three" aria-label="Result">
        <div className={`kpi ${!close && c.saving > 0 ? "kpi-accent" : ""}`}>
          <div className="kpi-label">{c.saving >= 0 ? "Electric saves" : "Electric costs more"}</div>
          <div className="kpi-value">{gbp(Math.abs(c.saving))}</div>
          <div className="xs muted">Per truck over {i.years} {i.years === 1 ? "year" : "years"}{close ? ". Too close to call" : ""}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Cost per mile</div>
          <div className="kpi-value">{N0.format(c.electric.per_mile * 100)}p<span className="unit">electric</span></div>
          <div className="xs muted">{N0.format(c.diesel.per_mile * 100)}p diesel, before driver wages</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">{c.upfront_extra >= 0 ? "Extra money up front" : "Less money up front"}</div>
          <div className="kpi-value">{gbp(Math.abs(c.upfront_extra))}</div>
          <div className="xs muted">For {i.trucks === 1 ? "the truck" : `all ${i.trucks} trucks`} and chargers, after grants</div>
        </div>
      </section>

      <CostRace i={i} c={c} />

      <section className="panel section" aria-labelledby="sw-where">
        <div className="panel-head"><h2 id="sw-where">Where the money goes</h2><span className="right xs muted">Per truck, {N0.format(c.miles)} miles</span></div>
        <div className="sw-legend small" aria-hidden="true"><span className="d">Diesel</span><span className="e">Electric</span></div>
        <table className="sw-bars">
          <thead className="sr-only"><tr><th scope="col">Cost</th><th scope="col">Diesel</th><th scope="col">Electric</th></tr></thead>
          <tbody>
            {lines.map(([k, label]) => (
              <tr key={k}>
                <th scope="row">{label}</th>
                <td className="d"><i style={{ width: `${(c.diesel[k] / max) * 100}%` }} /><span>{gbp(c.diesel[k])}</span></td>
                <td className="e"><i style={{ width: `${(c.electric[k] / max) * 100}%` }} /><span>{gbp(c.electric[k])}</span></td>
              </tr>
            ))}
            <tr className="total"><th scope="row">Total</th><td><span>{gbp(c.diesel.total)}</span></td><td><span>{gbp(c.electric.total)}</span></td></tr>
          </tbody>
        </table>
        <p className="small muted sw-pad">{i.truck_grant ? `Includes a ${gbp(c.grant)} grant per truck. ` : "No truck grant included. "}Each truck avoids about {N0.format(c.co2_saved_kg / 1000)} tonnes of CO₂e.</p>
      </section>

      <section className="panel section" aria-labelledby="sw-turn">
        <div className="panel-head"><h2 id="sw-turn">What would change the answer</h2></div>
        <div className="figures sw-pad">
          <div><b>{be.diesel === null ? "None" : `${N0.format(be.diesel)}p`}</b><span>Diesel price a litre, ex VAT, where the two cost the same. You entered {N1.format(i.diesel_ppl)}p.</span></div>
          <div><b>{be.power === null ? "None" : `${N1.format(be.power)}p`}</b><span>Depot price per kWh where they cost the same. You entered {N1.format(i.depot_ppkwh)}p.</span></div>
          <div><b>{be.miles === null ? "None" : N0.format(be.miles)}</b><span>Miles a day where they cost the same. You entered {N0.format(i.miles_per_day)}.</span></div>
        </div>
        <p className="small muted sw-pad">If just one thing changed, electric would be:</p>
        <ul className="sw-ifs small">
          {swings.map((w) => <li key={w.label}><span>{w.label}</span><b className={w.saving >= 0 ? "ok" : "bad"}>{gbp(Math.abs(w.saving))} {w.saving >= 0 ? "cheaper" : "dearer"}</b></li>)}
        </ul>
      </section>

      <MoreList label="Your prices" className="section">
        <MoreRow icon="fleet" title="Truck prices, grant and finance" summary={`${gbp(i.electric_price)} electric, ${gbp(i.diesel_price)} diesel, ${N1.format(i.finance_pct)}% finance`}>
          <div className="sw-inputs flat">
            {num("electric_price", "Electric truck, before grant", "£")}
            {num("diesel_price", i.old_truck ? "Your truck, worth today" : "Diesel truck", "£")}
            {num("finance_pct", "Finance rate", "% a year")}
            {num("electric_resale_pct", "Electric resale value", "% of price", "No mature used market yet, so be cautious")}
            {num("diesel_resale_pct", "Diesel resale value", "% of price")}
          </div>
          <Switch checked={i.truck_grant} onChange={(v) => set({ truck_grant: v })}>Include the Zero Emission Truck Grant, up to £{N0.format(CLASSES[i.truck].grant_cap)}</Switch>
        </MoreRow>
        <MoreRow icon="fuel" title="Fuel and electricity" summary={`Diesel ${N1.format(i.diesel_ppl)}p a litre, depot ${N1.format(i.depot_ppkwh)}p, public ${N1.format(i.public_ppkwh)}p per kWh`}>
          <div className="sw-inputs flat">
            {num("diesel_ppl", "Diesel price, ex VAT", "p a litre")}
            {num("mpg", "Diesel economy", "mpg")}
            {num("kwh_per_mile", "Electric energy use", "kWh a mile")}
            {num("depot_ppkwh", "Depot electricity", "p per kWh", "Include standing charges")}
            {num("public_ppkwh", "Public charging", "p per kWh")}
            {!auto && num("public_pct", "Charged in public", "% of energy")}
          </div>
          <Switch checked={auto} onChange={(v) => set({ public_pct: v ? null : Math.round(publicShare(i) * 100) })}>Work out public charging from the battery and your miles ({N0.format(c.public_share * 100)}% now)</Switch>
        </MoreRow>
        <MoreRow icon="plug" title="Chargers and grid" summary={`${gbp(i.charger_cost)} a truck, ${gbp(i.grid_cost)} for the grid connection`}>
          <div className="sw-inputs flat">
            {num("charger_cost", "Charger, installed", "£ a truck", "Sharing chargers? Enter less")}
            {num("grid_cost", "Grid connection, whole site", "£", "A placeholder until you have a quote")}
            {num("charger_life", "Charger life", "years")}
          </div>
          <Switch checked={i.depot_grant} onChange={(v) => set({ depot_grant: v })}>Include the Depot Charging Scheme: 60% of chargers and groundworks, up to £1 million, not the grid connection</Switch>
        </MoreRow>
        <MoreRow icon="sliders" title="Maintenance and tax" summary={`${N1.format(i.electric_maint_ppm)}p a mile electric, ${N1.format(i.diesel_maint_ppm)}p diesel`}>
          <div className="sw-inputs flat">
            {num("electric_maint_ppm", "Electric maintenance", "p a mile")}
            {num("diesel_maint_ppm", "Diesel maintenance", "p a mile")}
            {num("road_tax", "Diesel tax and HGV levy", "£ a year")}
          </div>
        </MoreRow>
      </MoreList>
    </>
  );
}

function PowerTab({ i, num, set, copied, onCopy }: { i: PlanInputs; num: NumFn; set(x: Partial<PlanInputs>): void; copied: boolean; onCopy(): void }) {
  const d = useMemo(() => depotPlan(i), [i]);
  const max = Math.max(d.flat_out_kw, d.shared_kw, i.spare_kw, 1);
  const rows: [string, number, string][] = [
    ["All chargers flat out", d.flat_out_kw, `Done in about ${fmtDuration(d.flat_out_hours * 60)}, then idle`],
    ["Sharing power all night", d.shared_kw, `About ${N0.format(Math.ceil(d.shared_each_kw))} kW a truck for ${N1.format(d.hours)} hours`],
  ];
  return (
    <>
      <section className="panel section" aria-labelledby="sw-park">
        <div className="panel-head"><h2 id="sw-park">Your depot overnight</h2></div>
        <div className="sw-inputs">
          <Clock label="Trucks back by" value={i.arrive} onChange={(v) => set({ arrive: v })} />
          <Clock label="Trucks leave at" value={i.leave} onChange={(v) => set({ leave: v })} />
          {num("charger_kw", "Charger size", "kW each", "One per truck")}
          {num("spare_kw", "Spare supply at night", "kW", "Agreed capacity less what the site uses")}
        </div>
      </section>

      <DepotNight i={i} />

      <section className="panel section" aria-labelledby="sw-night">
        <div className="panel-head"><h2 id="sw-night">Power for the night</h2><span className="right xs muted">{N0.format(d.kwh_all)} kWh for {i.trucks} {i.trucks === 1 ? "truck" : "trucks"}</span></div>
        <div className="sw-power">
          {rows.map(([label, kw, note], n) => (
            <div key={label} className={`sw-prow ${n ? "shared" : ""}`}>
              <div className="sw-plabel"><b>{label}</b><span className="xs muted">{note}</span></div>
              <div className="sw-ptrack"><i style={{ width: `${(kw / max) * 100}%` }} /><em style={{ left: `${(i.spare_kw / max) * 100}%` }} /></div>
              <b className="sw-pval">{fmtKw(Math.ceil(kw))}</b>
            </div>
          ))}
          <p className="xs muted"><span className="sw-tick" aria-hidden="true" /> Your spare supply: {fmtKw(i.spare_kw)}</p>
        </div>
        <div className={`callout sw-callout ${d.fits === "no" ? "bad" : "ok"}`}>
          {!d.charger_ok ? <><b>These chargers are too small.</b> A truck needs {N0.format(d.kwh_each)} kWh a night, so at least {N0.format(Math.ceil(d.shared_each_kw))} kW for the whole stay.</>
            : d.fits === "flat_out" ? <><b>You have enough power.</b> Every charger can run flat out on your spare supply.</>
            : d.fits === "shared" ? <><b>You may not need a bigger connection.</b> Sharing power through the night fits your spare supply. Running flat out would need {fmtKw(d.flat_out_kw - i.spare_kw)} more.</>
            : <><b>Your spare supply covers about {d.trucks_now} of {i.trucks} trucks.</b> For all of them you'd need {fmtKw(Math.ceil(d.shared_kw - i.spare_kw))} more, or about {N0.format(Math.ceil(d.battery_kwh / 10) * 10)} kWh of battery storage if the site has power to spare by day.</>}
        </div>
        <p className="small muted sw-pad">Sharing power needs chargers with load management. It assumes the same day's miles for every truck, so leave some headroom for late returns.</p>
      </section>

      <section className="panel section" aria-labelledby="sw-dno">
        <div className="panel-head"><h2 id="sw-dno">Ask your network operator first</h2></div>
        <div className="sw-pad stack gap-12">
          <p className="small" style={{ margin: 0 }}>A new connection often takes 18 to 36 months, longer than ordering the trucks. This message has the figures they'll need. Your operator's name is on your electricity bill, or at <a href="https://www.energynetworks.org/customers/find-my-network-operator" target="_blank" rel="noreferrer">Energy Networks Association</a>.</p>
          <pre className="sw-message">{networkOperatorMessage(i)}</pre>
          <div><button className="btn primary" onClick={onCopy}><Icon name={copied ? "check" : "copy"} size="sm" />{copied ? "Copied" : "Copy message"}</button></div>
        </div>
      </section>
    </>
  );
}

function RangeTab({ i, num, set }: { i: PlanInputs; num: NumFn; set(x: Partial<PlanInputs>): void }) {
  const r = useMemo(() => rangePlan(i), [i]), l = useMemo(() => loadPlan(i), [i]);
  const max = Math.max(r.miles, i.miles_per_day) * 1.05;
  const stop = (min: number) => (min <= 45 ? "fits in a 45-minute driver's break" : `takes longer than a 45-minute driver's break`);
  return (
    <>
      <DayDrive i={i} />

      <section className="panel section" aria-labelledby="sw-range">
        <div className="panel-head"><h2 id="sw-range">Miles on one charge</h2></div>
        <div className="sw-power">
          {([["Normal day", r.miles], ["Cold winter day", r.winter_miles]] as const).map(([label, miles]) => (
            <div key={label} className="sw-prow shared">
              <div className="sw-plabel"><b>{label}</b></div>
              <div className="sw-ptrack"><i style={{ width: `${(miles / max) * 100}%` }} /><em style={{ left: `${(i.miles_per_day / max) * 100}%` }} /></div>
              <b className="sw-pval">{N0.format(miles)} mi</b>
            </div>
          ))}
          <p className="xs muted"><span className="sw-tick" aria-hidden="true" /> Your day: {N0.format(i.miles_per_day)} miles</p>
        </div>
        <div className={`callout sw-callout ${r.short > 0 ? "bad" : "ok"}`}>
          {r.short > 0 ? <><b>You'd need to charge on the road.</b> About {N0.format(r.topup_kwh)} kWh a day, or {fmtDuration(r.topup_min)} at {TOPUP_KW} kW, which {stop(r.topup_min)}. In winter it's {N0.format(r.winter_topup_kwh)} kWh.</>
            : r.winter_short > 0 ? <><b>Fine most of the year.</b> On a cold day you'd need about {N0.format(r.winter_topup_kwh)} kWh on the road, or {fmtDuration(Math.max(1, r.winter_topup_min))} at {TOPUP_KW} kW, which {stop(r.winter_topup_min)}.</>
            : <><b>One overnight charge covers the day,</b> with {N0.format(r.winter_miles - i.miles_per_day)} miles to spare in winter.</>}
          {r.winter_short > 0 && <> <a href="/map">Find truck charging on the map</a></>}
        </div>
        <div className="sw-inputs">
          {num("battery_kwh", "Battery size", "kWh", "85% is used, leaving a reserve")}
          {num("kwh_per_mile", "Energy use", "kWh a mile")}
          {num("winter_pct", "Range lost in winter", "%")}
        </div>
      </section>

      <section className="panel section" aria-labelledby="sw-load">
        <div className="panel-head"><h2 id="sw-load">Payload</h2></div>
        <div className="figures sw-pad">
          <div><b>{N0.format(l.lost_kg)} kg</b><span>Less payload than the diesel, or {N1.format(l.lost_pct)}%</span></div>
          <div><b>{N0.format(l.extra_trips_pct)}%</b><span>More trips to move the same freight, if every load hits the weight limit</span></div>
        </div>
        <div className="sw-inputs">
          {num("diesel_payload_kg", "Diesel payload", "kg")}
          {num("electric_payload_kg", "Electric payload", "kg")}
          {i.weight_limited && num("driver_ppm", "Driver cost on extra trips", "p a mile")}
        </div>
        <div className="sw-pad"><Switch checked={i.weight_limited} onChange={(v) => set({ weight_limited: v })}>My loads reach the weight limit before the trailer is full</Switch></div>
      </section>
    </>
  );
}

/** A number with its unit. It takes effect as you type, and tidies itself when you leave the box. */
function Num({ label, unit, hint, value, onChange }: { label: string; unit: string; hint?: ReactNode; value: number; onChange(v: number): void }) {
  const id = useId();
  const show = (n: number) => String(Math.round(n * 100) / 100);
  const [text, setText] = useState(show(value));
  const [focus, setFocus] = useState(false);
  useEffect(() => { if (!focus) setText(show(value)); }, [value, focus]);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="sw-num">
        <input id={id} className="input" inputMode="decimal" autoComplete="off" value={text} aria-describedby={`${id}-u`}
          onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
          onChange={(e) => { const t = e.target.value; setText(t); const n = Number(t.replace(/[£,\s]/g, "")); if (t.trim() !== "" && Number.isFinite(n)) onChange(n); }} />
        <span id={`${id}-u`} className="sw-unit">{unit}</span>
      </div>
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

/** Half-hour steps through the day. */
function Clock({ label, value, onChange }: { label: string; value: number; onChange(v: number): void }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="select" value={Math.round(value * 2) / 2} onChange={(e) => onChange(Number(e.target.value))}>
        {Array.from({ length: 48 }, (_, n) => <option key={n} value={n / 2}>{String(n >> 1).padStart(2, "0")}:{n % 2 ? "30" : "00"}</option>)}
      </select>
    </div>
  );
}
