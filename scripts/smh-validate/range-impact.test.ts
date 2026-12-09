/**
 * What changes if the ETF chart fetch goes 1y -> 2y?
 *
 * The 252-day momentum term needs 253 bars and a 1y fetch returns 252, so the
 * fix is a range change. This asserts the blast radius by feeding the SAME
 * shipped functions a 252-bar tail and a 502-bar series and diffing every
 * output, rather than reasoning about lookback windows.
 *
 *   SMH_VALIDATE=1 npx vitest run scripts/smh-validate/range-impact.test.ts
 */
import { describe, it } from "vitest";
import {
  calcRRG,
  calcMansfieldRS,
  calcAcceleration,
  calcMomentumComposite,
  calcCMF,
  calcOBVSlope,
} from "@/lib/sector-rotation/math";
import { computeRotationTurn } from "@/lib/sector-rotation/rotation-turn";

const UA = "Mozilla/5.0";

type Bars = { ts: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[] };

async function bars(sym: string, range: string): Promise<Bars> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=${range}&interval=1d`;
  const j = await (await fetch(url, { headers: { "User-Agent": UA } })).json();
  const r = j.chart.result[0];
  const q = r.indicators.quote[0];
  const out: Bars = { ts: [], o: [], h: [], l: [], c: [], v: [] };
  for (let i = 0; i < r.timestamp.length; i++) {
    if (q.close[i] == null) continue;
    out.ts.push(r.timestamp[i]);
    out.o.push(q.open[i]);
    out.h.push(q.high[i]);
    out.l.push(q.low[i]);
    out.c.push(q.close[i]);
    out.v.push(q.volume[i]);
  }
  return out;
}

const tail = (b: Bars, n: number): Bars => ({
  ts: b.ts.slice(-n), o: b.o.slice(-n), h: b.h.slice(-n),
  l: b.l.slice(-n), c: b.c.slice(-n), v: b.v.slice(-n),
});

const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

function aligned(etf: Bars, spy: Bars) {
  const m = new Map(spy.ts.map((t, i) => [t, spy.c[i]]));
  const dates: string[] = [], e: number[] = [], s: number[] = [];
  for (let i = 0; i < etf.ts.length; i++) {
    const b = m.get(etf.ts[i]);
    if (!b) continue;
    dates.push(day(etf.ts[i])); e.push(etf.c[i]); s.push(b);
  }
  return { dates, e, s };
}

describe.skipIf(!process.env.SMH_VALIDATE)("1y vs 2y range impact", () => {
  it("diffs every engine output for SMH", async () => {
    const [smh2, spy2] = await Promise.all([bars("SMH", "2y"), bars("SPY", "2y")]);
    // The shipped 1y fetch: exactly what the engine sees today.
    const n1 = (await bars("SMH", "1y")).c.length;
    const smh1 = tail(smh2, n1);
    const spy1 = tail(spy2, n1);

    console.log(`\nbars: 1y=${smh1.c.length}  2y=${smh2.c.length}\n`);

    const a1 = aligned(smh1, spy1);
    const a2 = aligned(smh2, spy2);
    const rrg1 = calcRRG(smh1.c, spy1.c);
    const rrg2 = calcRRG(smh2.c, spy2.c);
    const t1 = computeRotationTurn(a1.dates, a1.e, a1.s, rrg1.quadrant);
    const t2 = computeRotationTurn(a2.dates, a2.e, a2.s, rrg2.quadrant);

    const rows: [string, unknown, unknown][] = [
      ["momentumComposite", calcMomentumComposite(smh1.c).toFixed(4), calcMomentumComposite(smh2.c).toFixed(4)],
      ["acceleration", calcAcceleration(smh1.c).toFixed(6), calcAcceleration(smh2.c).toFixed(6)],
      ["mansfieldRS", calcMansfieldRS(smh1.c, spy1.c).toFixed(6), calcMansfieldRS(smh2.c, spy2.c).toFixed(6)],
      ["cmf20", calcCMF(smh1.h, smh1.l, smh1.c, smh1.v, 20).toFixed(6), calcCMF(smh2.h, smh2.l, smh2.c, smh2.v, 20).toFixed(6)],
      ["obvTrend", calcOBVSlope(smh1.c, smh1.v, 20), calcOBVSlope(smh2.c, smh2.v, 20)],
      ["rsRatio", rrg1.rsRatio.toFixed(6), rrg2.rsRatio.toFixed(6)],
      ["rsMomentum", rrg1.rsMomentum.toFixed(6), rrg2.rsMomentum.toFixed(6)],
      ["quadrant", rrg1.quadrant, rrg2.quadrant],
      ["turn.stage", t1.stage, t2.stage],
      ["turn.direction", t1.direction, t2.direction],
      ["turn.rsLowDate", t1.rsLowDate, t2.rsLowDate],
      ["turn.legLowDate", t1.legLowDate, t2.legLowDate],
      ["turn.turnDate", t1.turnDate, t2.turnDate],
      ["turn.confirmedDate", t1.confirmedDate, t2.confirmedDate],
      ["turn.quadrantDate", t1.quadrantDate, t2.quadrantDate],
      ["turn.quadrantLagBars", t1.quadrantLagBars, t2.quadrantLagBars],
      ["turn.heldSessions", t1.heldSessions, t2.heldSessions],
      ["turn.priorFailedAttempts", t1.priorFailedAttempts, t2.priorFailedAttempts],
      ["turn.distanceFromFastPct", t1.distanceFromFastPct.toFixed(6), t2.distanceFromFastPct.toFixed(6)],
    ];

    console.log("field                      1y (shipped)        2y (fixed)          same?");
    for (const [k, a, b] of rows) {
      const same = String(a) === String(b);
      console.log(`${k.padEnd(26)} ${String(a).padEnd(19)} ${String(b).padEnd(19)} ${same ? "yes" : "** CHANGED **"}`);
    }
  }, 120_000);
});
