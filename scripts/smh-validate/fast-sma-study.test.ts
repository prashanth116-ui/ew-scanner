/**
 * Is ROTATION_TURN.FAST_SMA = 20 the reason a V-bottom reads late — and does a
 * shorter window carry any edge, or just more signals?
 *
 * Same protocol as the rejected fast-quadrant study: point-in-time replay over
 * every ETF, measuring signal volume, lead, revert rate and forward relative
 * return against an unconditional control. Uses the SHIPPED computeRotationTurn
 * with FAST_SMA monkey-patched, so this measures the real detector.
 *
 *   SMH_VALIDATE=1 npx vitest run scripts/smh-validate/fast-sma-study.test.ts
 */
import { describe, it } from "vitest";
import { computeRotationTurn } from "@/lib/sector-rotation/rotation-turn";
import { ROTATION_TURN } from "@/lib/sector-rotation/config";
import { calcRRG } from "@/lib/sector-rotation/math";

const UA = "Mozilla/5.0";
const ETFS = "SMH IGV XBI XLV XLF XLY XLC XLI XLP XLE XLU XLRE XLB XLK KRE XHB XRT IYT ITA ARKX UFO AIQ CIBR WGMI DTCR BOTZ NLR QTUM GLD TLT HYG EEM UUP MAGS QQQ IWM ARKK".split(" ");
const FASTS = [5, 10, 15, 20];
const HORIZONS = [3, 5, 10, 20];

type S = { d: string[]; c: number[] };

async function series(sym: string): Promise<S | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=3y&interval=1d`;
  for (let a = 0; a < 3; a++) {
    try {
      const j = await (await fetch(url, { headers: { "User-Agent": UA } })).json();
      const r = j.chart.result[0];
      const q = r.indicators.quote[0];
      const d: string[] = [], c: number[] = [];
      for (let i = 0; i < r.timestamp.length; i++) {
        if (q.close[i] == null) continue;
        d.push(new Date(r.timestamp[i] * 1000).toISOString().slice(0, 10));
        c.push(q.close[i]);
      }
      return { d, c };
    } catch { await new Promise((r) => setTimeout(r, 400)); }
  }
  return null;
}

const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const median = (a: number[]) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const smaAt = (a: number[], n: number, i: number) =>
  i + 1 < n ? null : a.slice(i + 1 - n, i + 1).reduce((x, y) => x + y, 0) / n;

describe.skipIf(!process.env.SMH_VALIDATE)("FAST_SMA period study", () => {
  it("measures volume, lead, reverts and forward returns per window", async () => {
    const spy = await series("SPY");
    if (!spy) return;
    const spyBy = new Map(spy.d.map((d, i) => [d, spy.c[i]]));

    const data: { etf: string; dates: string[]; e: number[]; b: number[] }[] = [];
    for (let i = 0; i < ETFS.length; i += 8) {
      const batch = ETFS.slice(i, i + 8);
      const got = await Promise.all(batch.map((s) => series(s)));
      batch.forEach((etf, k) => {
        const s = got[k];
        if (!s) return;
        const dates: string[] = [], e: number[] = [], b: number[] = [];
        for (let j = 0; j < s.d.length; j++) {
          const sp = spyBy.get(s.d[j]);
          if (sp == null) continue;
          dates.push(s.d[j]); e.push(s.c[j]); b.push(sp);
        }
        if (dates.length > 200) data.push({ etf, dates, e, b });
      });
      if (i + 8 < ETFS.length) await new Promise((r) => setTimeout(r, 250));
    }
    console.log(`\nETFs: ${data.length}   sessions/ETF: ~${data[0].dates.length}\n`);

    const original = ROTATION_TURN.FAST_SMA;
    // Forward relative return from bar i to bar i+h, ETF vs SPY
    const fwd = (d: { e: number[]; b: number[] }, i: number, h: number) =>
      i + h >= d.e.length ? null : ((d.e[i + h] / d.e[i]) / (d.b[i + h] / d.b[i]) - 1) * 100;

    // Unconditional control over every evaluated bar
    const control: Record<number, number[]> = {};
    for (const h of HORIZONS) control[h] = [];
    const need = ROTATION_TURN.SLOW_SMA + ROTATION_TURN.LOOKBACK_BARS;
    for (const d of data) {
      for (let i = need; i < d.dates.length; i++) {
        for (const h of HORIZONS) { const r = fwd(d, i, h); if (r != null) control[h].push(r); }
      }
    }

    type Ev = { etf: string; idx: number; date: string; reverted: boolean; r: Record<number, number | null> };
    const byFast = new Map<number, Ev[]>();

    for (const FAST of FASTS) {
      (ROTATION_TURN as { FAST_SMA: number }).FAST_SMA = FAST;
      const events: Ev[] = [];
      for (const d of data) {
        const rs = d.e.map((v, i) => v / d.b[i]);
        let lastTurnDate: string | null = null;
        for (let i = need; i < d.dates.length; i++) {
          const e = d.e.slice(0, i + 1), b = d.b.slice(0, i + 1);
          const q = calcRRG(e, b).quadrant;
          const t = computeRotationTurn(d.dates.slice(0, i + 1), e, b, q);
          const fired = t.direction === "UP" && t.turnDate != null &&
            ["TURN_DETECTED", "TURN_CONFIRMED", "QUADRANT_CONFIRMED"].includes(t.stage);
          if (fired && t.turnDate !== lastTurnDate) {
            lastTurnDate = t.turnDate!;
            // revert = RS back below its fast SMA within 5 sessions of detection
            let reverted = false;
            for (let k = i + 1; k <= Math.min(i + 5, d.dates.length - 1); k++) {
              const s = smaAt(rs, FAST, k);
              if (s != null && rs[k] <= s) { reverted = true; break; }
            }
            const r: Record<number, number | null> = {};
            for (const h of HORIZONS) r[h] = fwd(d, i, h);
            events.push({ etf: d.etf, idx: i, date: d.dates[i], reverted, r });
          } else if (!fired) {
            lastTurnDate = null;
          }
        }
      }
      byFast.set(FAST, events);
    }
    (ROTATION_TURN as { FAST_SMA: number }).FAST_SMA = original;

    console.log("FAST  signals  /wk   revert5  " + HORIZONS.map((h) => `fwd${h}d`.padStart(9)).join("") + "   win20d");
    const weeks = (data[0].dates.length - need) / 5;
    for (const FAST of FASTS) {
      const ev = byFast.get(FAST)!;
      const rev = (ev.filter((e) => e.reverted).length / ev.length) * 100;
      const cells = HORIZONS.map((h) => {
        const v = ev.map((e) => e.r[h]).filter((x): x is number => x != null);
        return (mean(v) >= 0 ? "+" : "") + mean(v).toFixed(2);
      });
      const w20 = ev.map((e) => e.r[20]).filter((x): x is number => x != null);
      const win = (w20.filter((x) => x > 0).length / w20.length) * 100;
      console.log(
        String(FAST).padEnd(6) + String(ev.length).padStart(6) + (ev.length / weeks).toFixed(1).padStart(7) +
        (rev.toFixed(0) + "%").padStart(9) + cells.map((c) => c.padStart(9)).join("") + (win.toFixed(0) + "%").padStart(9)
      );
    }
    const cc = HORIZONS.map((h) => (mean(control[h]) >= 0 ? "+" : "") + mean(control[h]).toFixed(2));
    const cw = control[20];
    console.log(
      "CTRL  " + String(cc.length ? control[20].length : 0).padStart(6) + "      -" + "        -" +
      cc.map((c) => c.padStart(9)).join("") + ((cw.filter((x) => x > 0).length / cw.length) * 100).toFixed(0).padStart(8) + "%"
    );

    // Lead: for each FAST=20 event, the nearest earlier event from the shorter window on the same leg
    console.log("\nlead over FAST=20, matched within 20 sessions on the same ETF:");
    const base = byFast.get(20)!;
    for (const FAST of FASTS.filter((f) => f !== 20)) {
      const ev = byFast.get(FAST)!;
      const leads: number[] = [];
      let matched = 0;
      for (const b of base) {
        const cands = ev.filter((e) => e.etf === b.etf && e.idx <= b.idx && b.idx - e.idx <= 20);
        if (!cands.length) continue;
        matched++;
        leads.push(b.idx - Math.min(...cands.map((c) => c.idx)));
      }
      console.log(`  FAST=${String(FAST).padEnd(3)} matched ${matched}/${base.length} of the 20d events   median lead ${median(leads).toFixed(1)} sessions   mean ${mean(leads).toFixed(1)}`);
    }

    // Did the shorter window catch the SMH Nov 5 move?
    console.log("\nSMH events since 2026-11-01:");
    for (const FAST of FASTS) {
      const hits = byFast.get(FAST)!.filter((e) => e.etf === "SMH" && e.date >= "2026-11-01");
      console.log(`  FAST=${String(FAST).padEnd(3)} ${hits.length ? hits.map((h) => h.date).join(", ") : "nothing"}`);
    }
  }, 600_000);
});
