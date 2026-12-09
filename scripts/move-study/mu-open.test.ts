/**
 * Offline study: what did the ICT engine see on MU around 2026-10-07?
 * Runs the real engine over truncated series to answer "what was knowable when".
 */
import { describe, it } from "vitest";
import { runICTEngine, readStructuralBias } from "@/lib/ict/engine";
import { scoreICTSetup } from "@/lib/ict/scoring";
import { ICTState } from "@/lib/ict/types";
import { aggregateSessions } from "@/lib/ict/aggregate";

type Bars = { opens: number[]; highs: number[]; lows: number[]; closes: number[]; timestamps: number[] };

async function yahoo(sym: string, range: string, interval: string): Promise<Bars> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=${range}&interval=${interval}`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  const j = await res.json();
  const r = j.chart.result[0];
  const q = r.indicators.quote[0];
  const out: Bars = { opens: [], highs: [], lows: [], closes: [], timestamps: [] };
  r.timestamp.forEach((ts: number, i: number) => {
    if (q.close[i] == null || q.open[i] == null) return;
    out.opens.push(q.open[i]); out.highs.push(q.high[i]);
    out.lows.push(q.low[i]); out.closes.push(q.close[i]); out.timestamps.push(ts);
  });
  return out;
}

const slice = (b: Bars, n: number): Bars => ({
  opens: b.opens.slice(0, n), highs: b.highs.slice(0, n),
  lows: b.lows.slice(0, n), closes: b.closes.slice(0, n), timestamps: b.timestamps.slice(0, n),
});

function report(label: string, b: Bars, tf: string) {
  const s = runICTEngine(b.opens, b.highs, b.lows, b.closes, b.timestamps, tf);
  const sc = scoreICTSetup(s, b.opens, b.highs, b.lows, b.closes, tf);
  const bias = readStructuralBias(b.highs, b.lows, b.closes);
  console.log(
    `${label.padEnd(26)} state=${ICTState[s.currentState].padEnd(16)} order=${s.currentState} score=${String(sc.total).padStart(3)} bias=${bias}` +
    ` prot=${s.protectedLow?.toFixed(2) ?? "-"} bsl=${s.bslTarget?.toFixed(2) ?? "-"} fvg=${s.fvgZone ? s.fvgZone.lower.toFixed(2)+"-"+s.fvgZone.upper.toFixed(2) : "-"}`
  );
}

const RUN = !!process.env.MOVE_STUDY;

describe.skipIf(!RUN)("MU 2026-10-07", () => {
  it("daily ladder: before and after the reversal bar", async () => {
    const d = await yahoo("MU", "1y", "1d");
    const n = d.closes.length;
    const dates = d.timestamps.map(t => new Date(t * 1000).toISOString().slice(0, 10));
    console.log("\n--- DAILY (last bar " + dates[n-1] + ") ---");
    for (let k = 5; k >= 0; k--) report(`as of ${dates[n-1-k]}`, slice(d, n-k), "1d");
  }, 60000);

  it("1h ladder: bar by bar through the open", async () => {
    const h = await yahoo("MU", "2y", "1h");
    const n = h.closes.length;
    console.log("\n--- 1H (last 14 bars) ---");
    for (let k = 13; k >= 0; k--) {
      const ts = new Date((h.timestamps[n-1-k]) * 1000);
      const et = new Date(ts.getTime() - 4*3600*1000).toISOString().slice(0, 16).replace("T", " ");
      report(`close of ${et} ET`, slice(h, n-k), "1h");
    }
  }, 60000);

  it("4h ladder", async () => {
    const h = await yahoo("MU", "2y", "1h");
    const f = aggregateSessions(h, 4)!;
    const n = f.closes.length;
    console.log("\n--- 4H (last 6 bars) ---");
    for (let k = 5; k >= 0; k--) {
      const ts = new Date(f.timestamps[n-1-k] * 1000);
      const et = new Date(ts.getTime() - 4*3600*1000).toISOString().slice(0, 16).replace("T", " ");
      report(`close of ${et} ET`, slice(f as Bars, n-k), "4h");
    }
  }, 60000);
});
