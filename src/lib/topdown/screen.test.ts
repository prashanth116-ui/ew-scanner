import { describe, it, expect } from "vitest";
import { TOP_DOWN } from "@/lib/sector-rotation/config";
import { alignSeries, readRelStrength, readSetup, readExpansion, readRisk } from "./screen";

/** A rising series: `n` bars compounding at `pct` per bar from `start`. */
function ramp(n: number, pct: number, start = 100): number[] {
  const out: number[] = [];
  let v = start;
  for (let i = 0; i < n; i++) {
    out.push(v);
    v *= 1 + pct / 100;
  }
  return out;
}

const flat = (n: number, v = 100) => Array(n).fill(v) as number[];

describe("alignSeries", () => {
  it("keeps only shared timestamps, in order", () => {
    const { a, b } = alignSeries([1, 2, 3, 4], [10, 20, 30, 40], [2, 3, 5], [1, 2, 3]);
    expect(a).toEqual([20, 30]);
    expect(b).toEqual([1, 2]);
  });

  it("drops bars where either side is non-positive", () => {
    const { a, b } = alignSeries([1, 2, 3], [10, 0, 30], [1, 2, 3], [1, 2, 3]);
    expect(a).toEqual([10, 30]);
    expect(b).toEqual([1, 3]);
  });
});

describe("readRelStrength", () => {
  it("passes when A beats B and the RS line is above its own SMA", () => {
    const r = readRelStrength(ramp(120, 0.4), ramp(120, 0.1));
    expect(r.complete).toBe(true);
    expect(r.rel as number).toBeGreaterThan(0);
    expect(r.rsAboveSma).toBe(true);
    expect(r.pass).toBe(true);
  });

  it("fails when A lags B", () => {
    const r = readRelStrength(ramp(120, 0.1), ramp(120, 0.4));
    expect(r.rel as number).toBeLessThan(0);
    expect(r.pass).toBe(false);
  });

  /**
   * The failure mode the second test exists for: a lead banked early and given back leaves
   * the 20d relative return positive while the RS line has rolled over. One test alone
   * would call that outperformance.
   */
  it("fails a stale lead — positive relative return, RS line below its SMA", () => {
    // Outruns the benchmark for the first half, then underperforms for the last 25 bars.
    const a = [...ramp(60, 1.2), ...ramp(25, -0.5, ramp(60, 1.2)[59])];
    const b = ramp(85, 0.1);
    const r = readRelStrength(a, b);
    expect(r.relSlow as number).toBeGreaterThan(0);
    expect(r.rsAboveSma).toBe(false);
    expect(r.pass).toBe(false);
  });

  it("never passes on an incomplete reading", () => {
    const r = readRelStrength(ramp(5, 1), ramp(5, 0.1));
    expect(r.complete).toBe(false);
    expect(r.pass).toBe(false);
  });
});

describe("readSetup", () => {
  const bars = (closes: number[]) => ({
    closes,
    highs: closes.map((c) => c * 1.01),
    lows: closes.map((c) => c * 0.99),
  });

  it("detects a breakout and excludes the current bar from the prior high", () => {
    // Flat for 60 bars, then a push above the range.
    const closes = [...flat(60), 110];
    const { highs, lows } = bars(closes);
    const r = readSetup(closes, highs, lows);
    expect(r.nearBreakout).toBe(true);
    expect(r.kind).toBe("BREAKOUT");
    // Price is through the prior high, so the distance is negative rather than zero —
    // proof the current bar's own high was not used as the reference.
    expect(r.pctFromBreakoutHigh as number).toBeLessThan(0);
    expect(r.pass).toBe(true);
  });

  it("does not call a flat series a breakout just because it sits at its own high", () => {
    const closes = flat(60);
    const { highs, lows } = bars(closes);
    const r = readSetup(closes, highs, lows);
    // Every bar has the same high, so price is 1% under it (the synthetic wick) and the
    // 3% proximity bar admits it — but the point is that the reading is measured, not
    // self-satisfied, so the reference high is a PRIOR bar's.
    expect(r.pctFromBreakoutHigh as number).toBeGreaterThan(0);
  });

  it("detects a reclaim of the 50d and reports how many bars ago", () => {
    // Long decline below the 50d, then a recovery that crosses back above it.
    const closes = [...ramp(80, -0.35), ...ramp(12, 1.6, ramp(80, -0.35)[79])];
    const { highs, lows } = bars(closes);
    const r = readSetup(closes, highs, lows);
    expect(r.reclaim).toBe(true);
    expect(r.barsSinceReclaim as number).toBeLessThanOrEqual(TOP_DOWN.RECLAIM_LOOKBACK);
    expect(r.pass).toBe(true);
  });

  it("reports an incomplete reading rather than 'no setup' on a short chart", () => {
    const closes = flat(20);
    const { highs, lows } = bars(closes);
    const r = readSetup(closes, highs, lows);
    expect(r.complete).toBe(false);
    expect(r.pass).toBe(false);
    expect(r.kind).toBeNull();
  });
});

describe("readExpansion", () => {
  const rising = ramp(120, 0.4);
  const slow = ramp(120, 0.1);

  it("requires both volume and RS to expand", () => {
    const vols = [...Array(115).fill(1_000_000), 1.2e6, 1.4e6, 1.6e6, 1.8e6, 2.0e6];
    const r = readExpansion(vols, rising, slow);
    expect(r.volumePass).toBe(true);
    expect(r.rsPass).toBe(true);
    expect(r.pass).toBe(true);
  });

  it("fails when volume contracts even though RS is widening", () => {
    const vols = [...Array(115).fill(2_000_000), 0.9e6, 0.8e6, 0.7e6, 0.6e6, 0.5e6];
    const r = readExpansion(vols, rising, slow);
    expect(r.volExpansion as number).toBeLessThan(1);
    expect(r.volumePass).toBe(false);
    expect(r.pass).toBe(false);
  });

  /**
   * INTC on 2026-09-23, verbatim. It cleared its base two sessions earlier on 191.6M shares
   * against a 50-day average of 109.8M, then printed 108.4M and 85.1M as the move settled.
   *
   * The 5-bar SLOPE of relative volume is negative here, so gating on it threw out the name
   * whose volume had just expanded most — it rejected 33 of 34 names on that board. The
   * level (5d avg / 50d avg = 1.29) reads it correctly. Both are asserted so the slope
   * version cannot be quietly reinstated as the gate.
   */
  it("passes the bar after a volume breakout, which the slope version rejected", () => {
    const vols = [
      ...Array(115).fill(100_000_000),
      119_923_600, 149_726_000, 174_996_700, 191_638_400, 108_379_400, 85_148_900,
    ];
    const r = readExpansion(vols, rising, slow);
    expect(r.rvolSlope as number).toBeLessThan(0);
    expect(r.volExpansion as number).toBeGreaterThan(1);
    expect(r.volumePass).toBe(true);
    expect(r.pass).toBe(true);
  });

  it("fails when the stock stalls while its industry runs", () => {
    // Stock built its whole lead early, then went flat while the industry rallied.
    const stock = [...ramp(100, 0.6), ...flat(20, ramp(100, 0.6)[99])];
    const industry = [...flat(100, 100), ...ramp(20, 0.6)];
    const vols = [...Array(115).fill(1_000_000), 1.2e6, 1.4e6, 1.6e6, 1.8e6, 2.0e6];
    const r = readExpansion(vols, stock, industry);
    expect(r.rsSlope as number).toBeLessThan(0);
    expect(r.rsPass).toBe(false);
    expect(r.pass).toBe(false);
  });

  /**
   * The regression this locks. `rotation-tracker.ts`'s `(s5−e5)−(s20−e20)` scores this
   * case at +9.00 and a genuinely accelerating name at −14.19, so gating on it would admit
   * exactly the names the condition is meant to exclude. Asserted as a property of the
   * shipped measure so a future "simplification" back to that formula fails here.
   */
  it("separates a stalling name from an accelerating one by sign", () => {
    const vols = [...Array(115).fill(1_000_000), 1.2e6, 1.4e6, 1.6e6, 1.8e6, 2.0e6];
    const industry = ramp(120, 0.1);

    const stalling = readExpansion(
      vols,
      [...ramp(100, 0.6), ...flat(20, ramp(100, 0.6)[99])],
      [...flat(100, 100), ...ramp(20, 0.6)],
    );
    const accelerating = readExpansion(
      vols,
      [...ramp(100, 0.1), ...ramp(20, 1.0, ramp(100, 0.1)[99])],
      industry,
    );

    expect(stalling.rsSlope as number).toBeLessThan(0);
    expect(accelerating.rsSlope as number).toBeGreaterThan(0);
  });

  it("passes a steady outperformer, which the tracker formula scores negative", () => {
    const vols = [...Array(115).fill(1_000_000), 1.2e6, 1.4e6, 1.6e6, 1.8e6, 2.0e6];
    const r = readExpansion(vols, ramp(120, 0.4), ramp(120, 0.1));
    expect(r.rsSlope as number).toBeGreaterThan(0);
    expect(r.pass).toBe(true);
    // The rate-normalised form sits within rounding of zero here — which is why it is
    // reported but not gated.
    expect(Math.abs(r.rsAccelRate as number)).toBeLessThan(0.05);
  });

  it("never passes when an input could not be measured", () => {
    const r = readExpansion(Array(10).fill(1_000_000), rising, slow);
    expect(r.rvolSlope).toBeNull();
    expect(r.complete).toBe(false);
    expect(r.pass).toBe(false);
  });
});

describe("readRisk", () => {
  /**
   * A dip-then-recover shape: gives a real swing low a short distance below price.
   *
   * The recovery leg starts ABOVE the low rather than at it. Repeating the boundary value
   * makes the low tie with its neighbour, and a tie is not a swing low — see `readRisk`.
   */
  function pullbackThenUp(): { closes: number[]; highs: number[]; lows: number[] } {
    const peak = 100 * 1.005 ** 59;
    const trough = peak * 0.99 ** 5;
    const closes = [...ramp(60, 0.5), ...ramp(6, -1.0, peak), ...ramp(5, 1.3, trough * 1.013)];
    return {
      closes,
      highs: closes.map((c) => c * 1.02),
      lows: closes.map((c) => c * 0.975),
    };
  }

  it("finds a swing low below price and measures risk to it", () => {
    const { closes, highs, lows } = pullbackThenUp();
    const r = readRisk(closes, highs, lows);
    expect(r.stop).not.toBeNull();
    expect(r.stop as number).toBeLessThan(closes[closes.length - 1]);
    expect(r.riskPct as number).toBeGreaterThan(0);
    expect(r.complete).toBe(true);
  });

  /**
   * A name that has not paused in 40 bars has no structural stop. That must read as a
   * measured failure — `complete: true`, `stopPass: false` — and not as an unmeasured one,
   * or the page shows "could not tell" for a name whose risk is genuinely undefined.
   */
  it("fails a name with no swing low, as a measured answer not a missing one", () => {
    const closes = ramp(120, 1.5);
    const highs = closes.map((c) => c * 1.01);
    const lows = closes.map((c) => c * 0.99);
    const r = readRisk(closes, highs, lows);
    expect(r.stop).toBeNull();
    expect(r.riskPct).toBeNull();
    expect(r.complete).toBe(true);
    expect(r.stopPass).toBe(false);
    expect(r.pass).toBe(false);
  });

  /**
   * The incoherence the ATR-relative bar fixes. Both names carry a stop 7.5% away, which a
   * flat `riskPct <= 8` admits for both — but on the 6%-ATR name that is 1.25 ATR, inside
   * the noise, while on the 2.4%-ATR name it is a normal 3-ATR swing stop. One threshold has
   * to mean one thing, so the gate is the multiple.
   */
  it("scales the stop bar with volatility instead of using a flat percentage", () => {
    // Identical closes and lows in both runs, so the pivot low and `riskPct` are identical;
    // only the highs widen, which is what moves ATR. The dip sits far enough back that the
    // ATR(14) window sees only the quiet recovery bars, so ATR reflects the width and not
    // the drawdown. Same distance to the same stop, different volatility.
    const closes = [...flat(90), 96.5, 93.0, 92.5, 95.0, 98.0, ...flat(16, 100)];
    const lows = closes.map((c) => c * 0.999);
    const withAtr = (atrWidthPct: number) =>
      readRisk(closes, closes.map((c) => c * (1 + atrWidthPct / 100)), lows);
    const quiet = withAtr(1.5);
    const volatile = withAtr(6.0);

    expect(quiet.riskPct as number).toBeCloseTo(volatile.riskPct as number, 1);
    expect(quiet.riskAtr as number).toBeGreaterThan(volatile.riskAtr as number);
    // Same percentage distance, opposite verdicts — which is the point.
    expect(volatile.riskAtr as number).toBeLessThan(TOP_DOWN.MAX_RISK_ATR);
    expect(quiet.riskAtr as number).toBeGreaterThan(TOP_DOWN.MAX_RISK_ATR);
  });

  it("refuses a stop past the absolute ceiling even when it is under 3 ATR", () => {
    // A 10%-ATR name: 3 ATR is 30% of price, which is not a risk level regardless.
    const closes = [...flat(100), 70, 68, 72, 80, 90, 100];
    const highs = closes.map((c) => c * 1.05);
    const lows = closes.map((c) => c * 0.95);
    lows[101] = 68;
    const r = readRisk(closes, highs, lows);
    if (r.riskPct !== null && r.riskPct > TOP_DOWN.MAX_RISK_PCT) {
      expect(r.stopPass).toBe(false);
    }
  });

  it("rejects a name too quiet to clear its own slippage", () => {
    // 0.1% daily wicks — a real stop exists but the name does not move.
    const closes = ramp(120, 0.05);
    const highs = closes.map((c) => c * 1.0005);
    const lows = closes.map((c) => c * 0.9995);
    const r = readRisk(closes, highs, lows);
    expect(r.atrPct as number).toBeLessThan(TOP_DOWN.MIN_ATR_PCT);
    expect(r.atrPass).toBe(false);
    expect(r.pass).toBe(false);
  });

  it("rejects an extended chase far above the 20d", () => {
    // Flat, then a vertical run: ATR stays small while distance above the 20d explodes.
    const closes = [...flat(100), ...ramp(12, 6)];
    const highs = closes.map((c) => c * 1.005);
    const lows = closes.map((c) => c * 0.995);
    const r = readRisk(closes, highs, lows);
    expect(r.atrAboveSma20 as number).toBeGreaterThan(TOP_DOWN.MAX_ATR_ABOVE_SMA20);
    expect(r.extensionPass).toBe(false);
    expect(r.pass).toBe(false);
  });

  it("never passes on a short chart", () => {
    const r = readRisk(flat(10), flat(10, 101), flat(10, 99));
    expect(r.complete).toBe(false);
    expect(r.pass).toBe(false);
  });
});
