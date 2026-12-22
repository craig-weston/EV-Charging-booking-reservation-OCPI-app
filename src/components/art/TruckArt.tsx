// A generic side-on HGV for the Switch planner's scenes: artic or rigid, diesel or electric, with an
// optional look inside. Drawn here, not any maker's design. Decorative: the page says it all in words.
import type { TruckClass } from "../../../shared/switchplan";

interface Props {
  truck: TruckClass;
  electric: boolean;
  /** Degrees the wheels have turned. */
  turn?: number;
  /** Battery from 0 to 1. */
  level?: number;
  /** Fade the body to show what's underneath. */
  inside?: boolean;
  moving?: boolean;
}

/** Wheel centres, and where the cab starts. The truck faces right. */
const SHAPE: Record<TruckClass, { w: number; box: number; cab: number; free: number[]; drive: number[]; steer: number }> = {
  artic44: { w: 360, box: 252, cab: 262, free: [38, 68, 98], drive: [216, 246], steer: 326 },
  artic40: { w: 360, box: 252, cab: 262, free: [38, 68, 98], drive: [236], steer: 326 },
  rigid26: { w: 268, box: 160, cab: 170, free: [], drive: [42, 72], steer: 234 },
  rigid18: { w: 268, box: 160, cab: 170, free: [], drive: [56], steer: 234 },
};
export const truckWidth = (t: TruckClass) => SHAPE[t].w;

export function TruckArt({ truck, electric, turn = 0, level = 1, inside = false, moving = false }: Props) {
  const s = SHAPE[truck], c = s.cab, last = s.drive[s.drive.length - 1];
  const packs = 5, packX = last + 19, packW = s.steer - 19 - packX;
  return (
    <svg className={`tk ${electric ? "e" : "d"} ${inside ? "inside" : ""} ${moving ? "moving" : ""}`} viewBox={`0 0 ${s.w} 126`} aria-hidden="true" focusable="false">
      {!electric && <g className="tk-smoke"><circle cx={c + 3} cy="8" r="4" /><circle cx={c + 3} cy="8" r="4" /><circle cx={c + 3} cy="8" r="4" /></g>}
      <ellipse className="tk-shadow" cx={s.w / 2} cy="121" rx={s.w / 2 - 8} ry="4" />
      <g className="tk-ride">
        <rect className="tk-frame" x="10" y="92" width={s.w - 30} height="7" rx="2" />
        {/* underneath: tank or batteries */}
        {electric ? (
          <g>
            <rect className="tk-pack" x={packX} y="84" width={packW} height="25" rx="4" />
            {Array.from({ length: packs }, (_, n) => (
              <rect key={n} className={`tk-cell ${level * packs > n + 0.02 ? "on" : ""}`} x={packX + 4 + n * ((packW - 6) / packs)} y="89" width={(packW - 6) / packs - 3} height="15" rx="1.5" />
            ))}
          </g>
        ) : <g><rect className="tk-tank" x={packX + 4} y="87" width={packW - 10} height="21" rx="9" /><path className="tk-strap" d={`M${packX + 16} 87v21M${packX + packW - 18} 87v21`} /></g>}
        <g className="tk-body">
          <rect className="tk-box" x="6" y="12" width={s.box - 6} height="78" rx="4" />
          <path className="tk-seam" d={Array.from({ length: Math.floor(s.box / 42) - 1 }, (_, n) => `M${(n + 1) * 42 + 6} 16v70`).join("")} />
          <rect className="tk-stripe" x="6" y="72" width={s.box - 6} height="7" />
          {electric && <path className="tk-bolt" d={`M${s.box / 2 + 6} 24l-20 25h14l-6 18 20-25h-14z`} />}
          <path className="tk-cab" d={`M${c} 20q0-6 6-6h50q8 0 11 7l14 34q3 7 3 14v22q0 5-5 5h-79z`} />
          <path className="tk-glass" d={`M${c + 40} 26h14q5 0 7 5l9 23h-30z`} />
          <path className="tk-seam" d={`M${c + 34} 24v66M${c + 40} 62h10`} />
          <rect className="tk-lamp" x={c + 76} y="74" width="8" height="7" rx="2" />
        </g>
        <rect className="tk-tail" x="6" y="82" width="4" height="8" rx="1" />
        {!electric && <rect className="tk-pipe" x={c} y="10" width="6" height="72" rx="3" />}
        {/* what the body hides */}
        <g className="tk-parts">
          {electric ? <>
            <path className="tk-cable" d={`M${c + 60} 70H${c + 14}V88M${packX + 4} 100H${last}`} />
            <rect className="tk-part" x={c + 44} y="60" width="30" height="20" rx="4" />
          </> : <>
            <path className="tk-shaft" d={`M${c + 26} 78L${last} 104`} />
            <rect className="tk-part" x={c + 34} y="54" width="42" height="32" rx="4" />
            <path className="tk-fins" d={`M${c + 42} 54v-6M${c + 51} 54v-6M${c + 60} 54v-6M${c + 69} 54v-6`} />
            <path className="tk-part" d={`M${c + 32} 58v24l-20-5v-14z`} />
          </>}
        </g>
      </g>
      {[...s.free, ...s.drive, s.steer].map((x) => (
        <g key={x} transform={`translate(${x} 106)`}>
          <circle className="tk-tyre" r="14.5" />
          <g transform={`rotate(${turn % 360})`}><circle className="tk-hub" r="8" /><path className="tk-spoke" d="M0-7V7M-7 0H7" /></g>
          {electric && s.drive.includes(x) && <circle className="tk-motor" r="11" />}
        </g>
      ))}
    </svg>
  );
}
