/**
 * The six conditions, as pure functions over price series.
 *
 * Isomorphic on purpose — no `server-only` anywhere in this file or its imports — so the
 * page renders the same definitions the API gates on. Moving a runtime value from here
 * into a `server-only` module passes `tsc` and vitest and then fails the Turbopack build
 * (see the root CLAUDE.md on `turn-badge.tsx`).
 *
 * Two rules run through all six:
 *
 * 1. NULL IS NOT FALSE. Every reading carries `complete`, and an incomplete reading never
 *    passes. "Could not measure" and "measured, and the answer is no" lead to different
 *    decisions, and collapsing them is how a screen quietly starts admitting names it has
 *    no evidence about.
 * 2. EACH CONDITION REPORTS ITS OWN INPUTS. `setup.pass` is useless on its own; the reader
 *    needs to know whether it was a breakout, a reclaim or a coil, and how far from the
 *    pivot. A boolean with no parts behind it cannot be argued with, so it gets believed.
 */

import { TOP_DOWN } from "@/lib/sector-rotation/config";
import type {
  RelStrengthReading, SetupReading, ExpansionReading, RiskReading, SetupKind,
} from "./types";

// ── series helpers ──

function pctReturn(series: number[], bars: number): number | null {
  const n = series.length;
  if (n < bars + 1) return null;
  const then = series[n - 1 - bars];
  if (!(then > 0)) return null;
  return (series[n - 1] / then - 1) * 100;
}

function sma(series: number[], period: number, at = series.length - 1): number | null {
  if (at < period - 1 || at >= series.length) return null;
  let sum = 0;
  for (let i = at - period + 1; i <= at; i++) sum += series[i];
  return sum / period;
}

/** Simple (non-Wilder) ATR over `period` bars ending at `at`. */
function atr(highs: number[], lows: number[], closes: number[], period: number, at = closes.length - 1): number | null {
  if (at < period || at >= closes.length) return null;
  let sum = 0;
  for (let i = at - period + 1; i <= at; i++) {
    sum += Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1]),
    );
  }
  return sum / period;
}

/** Least-squares slope of the last `n` values, in units of value-per-bar. */
function slope(values: number[], n: number): number | null {
  if (values.length < n || n < 2) return null;
  const tail = values.slice(values.length - n);
  const meanX = (n - 1) / 2;
  let meanY = 0;
  for (const v of tail) meanY += v;
  meanY /= n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - meanX) * (tail[i] - meanY);
    den += (i - meanX) ** 2;
  }
  return den === 0 ? null : num / den;
}

const round2 = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const round4 = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10000) / 10000);

/**
 * Trim two dated series to the bars they share.
 *
 * A relative return computed off two differently-dated arrays compares a stock's last 20
 * bars against whatever 20 bars the ETF happened to have, which on any halted or
 * newly-listed name silently measures a different window at each rung.
 */
export function alignSeries(
  aTs: number[], aCloses: number[],
  bTs: number[], bCloses: number[],
): { a: number[]; b: number[] } {
  const bIdx = new Map<number, number>();
  for (let i = 0; i < bTs.length; i++) bIdx.set(bTs[i], i);
  const a: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < aTs.length; i++) {
    const j = bIdx.get(aTs[i]);
    if (j === undefined) continue;
    if (!(aCloses[i] > 0) || !(bCloses[j] > 0)) continue;
    a.push(aCloses[i]);
    b.push(bCloses[j]);
  }
  return { a, b };
}

// ── Conditions 1-3: is A outperforming B, and still ──

/**
 * Used unchanged at all three rungs — sector vs SPY, industry vs sector, stock vs
 * industry. "Outperforming" has to mean the same thing at every level or the cascade is
 * three unrelated tests stacked to look like one argument.
 *
 * Two facts, not one. The relative return says A beat B over the lookback; the RS line
 * sitting above its own SMA says the lead is CURRENT rather than banked weeks ago and
 * since given back. Either test alone admits the other's failure mode.
 *
 * Both series must already be aligned by date; see `alignSeries`.
 */
export function readRelStrength(a: number[], b: number[]): RelStrengthReading {
  const n = Math.min(a.length, b.length);
  const rel = (() => {
    const ra = pctReturn(a, TOP_DOWN.REL_LOOKBACK);
    const rb = pctReturn(b, TOP_DOWN.REL_LOOKBACK);
    return ra !== null && rb !== null ? ra - rb : null;
  })();
  const relSlow = (() => {
    const ra = pctReturn(a, TOP_DOWN.REL_LOOKBACK_SLOW);
    const rb = pctReturn(b, TOP_DOWN.REL_LOOKBACK_SLOW);
    return ra !== null && rb !== null ? ra - rb : null;
  })();

  let rsAboveSma: boolean | null = null;
  if (n >= TOP_DOWN.RS_SMA_PERIOD) {
    const ratio: number[] = [];
    for (let i = 0; i < n; i++) ratio.push(a[i] / b[i]);
    const ma = sma(ratio, TOP_DOWN.RS_SMA_PERIOD);
    if (ma !== null) rsAboveSma = ratio[ratio.length - 1] > ma;
  }

  const complete = rel !== null && rsAboveSma !== null;
  return {
    rel: round2(rel),
    relSlow: round2(relSlow),
    rsAboveSma,
    pass: complete && (rel as number) > TOP_DOWN.MIN_REL_RETURN && rsAboveSma === true,
    complete,
  };
}

// ── Condition 4: near a breakout, reclaim, or tight consolidation ──

/**
 * Three shapes, any one of which counts. They are alternatives rather than one test
 * because they are the same idea caught at different moments: supply about to be cleared
 * (breakout), supply just cleared at the 50d (reclaim), supply absent and range
 * collapsing (coil). A screen admitting only breakouts arrives after the move; one
 * admitting only coils never confirms.
 *
 * The breakout high deliberately EXCLUDES the current bar. Including it makes the test
 * self-satisfying — today's high is always within 0% of itself — which is the trap
 * `computeTriggerLevel` documents in the Transition scanner, where using the most recent
 * swing high made every ChoCH read as TRIGGERED.
 */
export function readSetup(
  closes: number[], highs: number[], lows: number[],
): SetupReading {
  const n = closes.length;
  const price = closes[n - 1];
  const empty: SetupReading = {
    nearBreakout: null, pctFromBreakoutHigh: null, reclaim: null, barsSinceReclaim: null,
    coil: null, atrRatio5v20: null, rangePct: null, kind: null, pass: false, complete: false,
  };
  if (n < TOP_DOWN.BREAKOUT_LOOKBACK + 2 || !(price > 0)) return empty;

  // near breakout — prior-bar highs only
  let priorHigh = -Infinity;
  for (let i = n - 1 - TOP_DOWN.BREAKOUT_LOOKBACK; i < n - 1; i++) priorHigh = Math.max(priorHigh, highs[i]);
  const pctFromBreakoutHigh = priorHigh > 0 ? ((priorHigh - price) / priorHigh) * 100 : null;
  const nearBreakout = pctFromBreakoutHigh !== null
    ? pctFromBreakoutHigh <= TOP_DOWN.BREAKOUT_PROXIMITY_PCT
    : null;

  // reclaim — crossed above the 50d within the lookback and still above it
  let reclaim: boolean | null = null;
  let barsSinceReclaim: number | null = null;
  if (n >= 51) {
    const sma50Now = sma(closes, 50);
    const holding = sma50Now !== null ? price > sma50Now : null;
    if (holding === null) {
      reclaim = null;
    } else if (!holding) {
      reclaim = false;
    } else {
      reclaim = false;
      for (let k = n - 1; k >= Math.max(50, n - TOP_DOWN.RECLAIM_LOOKBACK); k--) {
        const maK = sma(closes, 50, k);
        const maPrev = sma(closes, 50, k - 1);
        if (maK === null || maPrev === null) continue;
        if (closes[k] > maK && closes[k - 1] <= maPrev) {
          reclaim = true;
          barsSinceReclaim = n - 1 - k;
          break;
        }
      }
    }
  }

  // coil — volatility contracting AND the recent range genuinely tight
  const atr5 = atr(highs, lows, closes, 5);
  const atr20 = atr(highs, lows, closes, 20);
  const atrRatio5v20 = atr5 !== null && atr20 !== null && atr20 > 0 ? atr5 / atr20 : null;
  let rangePct: number | null = null;
  if (n >= TOP_DOWN.COIL_LOOKBACK) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let i = n - TOP_DOWN.COIL_LOOKBACK; i < n; i++) {
      hi = Math.max(hi, highs[i]);
      lo = Math.min(lo, lows[i]);
    }
    rangePct = ((hi - lo) / price) * 100;
  }
  const coil = atrRatio5v20 !== null && rangePct !== null
    ? atrRatio5v20 < TOP_DOWN.ATR_CONTRACTION_RATIO && rangePct <= TOP_DOWN.TIGHT_RANGE_PCT
    : null;

  const kind: SetupKind | null =
    nearBreakout === true ? "BREAKOUT" : reclaim === true ? "RECLAIM" : coil === true ? "COIL" : null;

  // Every branch was measurable. A null in any one of them means a shape could have been
  // present and gone unseen, so the reading is incomplete rather than a clean "no setup".
  const complete = nearBreakout !== null && reclaim !== null && coil !== null;

  return {
    nearBreakout,
    pctFromBreakoutHigh: round2(pctFromBreakoutHigh),
    reclaim,
    barsSinceReclaim,
    coil,
    atrRatio5v20: round4(atrRatio5v20),
    rangePct: round2(rangePct),
    kind,
    pass: complete && kind !== null,
    complete,
  };
}

// ── Condition 5: volume AND relative strength expanding ──

/**
 * Both, not either. Volume expanding without RS rising is participation in a move the
 * industry is making anyway; RS rising on falling volume is drift. The pair is the claim —
 * that something is being accumulated here specifically.
 *
 * ⚠️ DO NOT reuse `computeRSAcceleration` from `rotation-tracker.ts` here. Its formula,
 * `(stock5d − etf5d) − (stock20d − etf20d)`, differences a 5-BAR cumulative relative gain
 * against a 20-BAR one, so the 20-bar term is ~4x larger on any steady trend and dominates
 * the sign. Measured on three synthetic series against the industry:
 *
 *   | case                                   | that formula | RS-line slope |
 *   |----------------------------------------|--------------|---------------|
 *   | steady outperformer, +0.3pp/bar        |   −4.78      |      > 0      |
 *   | flat, then sharp outperformance        |  −14.19      |      > 0      |
 *   | stalled while the industry ran         |   **+9.00**  |      < 0      |
 *
 * It ranks the stalling name highest and the accelerating name lowest — the same class of
 * mistake the API CLAUDE.md records for `rsAccel = pctFrom50 − pctFrom200`, which is
 * "naturally deeply negative for healthy uptrends". This screen gates on the SLOPE of the
 * RS line instead, which separates all three cases correctly.
 *
 * The rate-normalised form (`rel5/5 − rel20/20`) is reported as `rsAccelRate` because it
 * is the defensible version of the original idea, but it is NOT gated: it sits within
 * rounding of zero for any constant-rate outperformance, so a threshold at 0 would decide
 * those names on compounding noise.
 *
 * `rsSlope` is normalised by the ratio level so it is comparable across names: a ratio of
 * 0.004 and one of 40 cannot share a raw slope threshold.
 *
 * ⚠️ VOLUME IS GATED ON A LEVEL, NOT A SLOPE, and the first version got this wrong. Gating
 * on the 5-bar slope of relative volume rejected 33 of 34 semiconductor names on the
 * 2026-09-23 board, because it asks whether volume is still ACCELERATING — which is false
 * on almost every bar after a breakout. INTC cleared its base on 2026-09-21 on 191.6M
 * shares, 1.75x its 50-day average, then printed 108.4M and 85.1M as the move settled; the
 * slope over those five bars is negative, so the test threw out the name whose volume had
 * just expanded most. The slope is highest a day or two BEFORE the event and negative
 * immediately after, which is the opposite of what a screen run after the close needs.
 *
 * `volExpansion` is the 5-day average volume over the 50-day average — has more stock
 * changed hands lately than usual. On the same board it separates INTC (1.29) from NVDA
 * (0.94) correctly. `rvolSlope` is still reported, because "expanding and still
 * accelerating" is worth seeing; it just does not decide anything.
 */
export function readExpansion(
  volumes: number[], stockAligned: number[], industryAligned: number[],
): ExpansionReading {
  let rvolSlope: number | null = null;
  let volExpansion: number | null = null;
  if (volumes.length >= 55) {
    const rvol: number[] = [];
    for (let i = volumes.length - 5; i < volumes.length; i++) {
      let sum = 0;
      for (let k = i - 49; k <= i; k++) sum += volumes[k];
      const avg = sum / 50;
      rvol.push(avg > 0 ? volumes[i] / avg : 0);
    }
    rvolSlope = slope(rvol, 5);

    const n = volumes.length;
    let recent = 0;
    for (let i = n - 5; i < n; i++) recent += volumes[i];
    let base = 0;
    for (let i = n - 50; i < n; i++) base += volumes[i];
    if (base > 0) volExpansion = (recent / 5) / (base / 50);
  }

  const len = Math.min(stockAligned.length, industryAligned.length);
  let rsSlope: number | null = null;
  let rsAccelRate: number | null = null;
  if (len >= 21) {
    const ratio: number[] = [];
    for (let i = 0; i < len; i++) ratio.push(stockAligned[i] / industryAligned[i]);
    const raw = slope(ratio, TOP_DOWN.RS_SLOPE_BARS);
    const level = ratio[len - 1];
    if (raw !== null && level > 0) rsSlope = (raw / level) * 100;

    const s = (i: number) => stockAligned[len - 1 - i];
    const e = (i: number) => industryAligned[len - 1 - i];
    if (s(5) > 0 && e(5) > 0 && s(20) > 0 && e(20) > 0) {
      const rel5 = (s(0) / s(5) - 1) * 100 - (e(0) / e(5) - 1) * 100;
      const rel20 = (s(0) / s(20) - 1) * 100 - (e(0) / e(20) - 1) * 100;
      rsAccelRate = rel5 / 5 - rel20 / 20;
    }
  }

  const complete = volExpansion !== null && rsSlope !== null;
  const volumePass = volExpansion !== null && volExpansion > TOP_DOWN.MIN_VOL_EXPANSION;
  const rsPass = rsSlope !== null && rsSlope > TOP_DOWN.MIN_RS_SLOPE;
  return {
    volExpansion: round2(volExpansion),
    rvolSlope: round4(rvolSlope),
    rsSlope: round4(rsSlope),
    rsAccelRate: round4(rsAccelRate),
    volumePass,
    rsPass,
    pass: complete && volumePass && rsPass,
    complete,
  };
}

// ── Condition 6: a clean risk level, not an extended chase ──

/**
 * Three separate questions, all of which have to answer yes:
 *
 *  - Is there a structural stop close enough to define the trade? A swing low 20% away is
 *    not a risk level, it is a hope.
 *  - Does the name move enough to clear its own slippage? Same 3% ATR bar as ENTRY_SCREEN
 *    and the focus list, for the reason recorded there.
 *  - Is the entry stretched? Distance above the 20d in ATRs, using the 3-ATR bar the
 *    Transition scanner's extension guard already uses.
 *
 * ⚠️ STOP DISTANCE IS MEASURED IN ATRs, NOT PERCENT, and the first version got this wrong.
 * A flat `riskPct <= 8` is incoherent with `MIN_ATR_PCT = 3`: the screen selects FOR
 * volatility and then demands a stop that, on a 6%-ATR name like ALAB or COHR, sits 1.3 ATR
 * away — inside the daily noise, so it would be taken out by an ordinary session. The same
 * 8% is 3.4 ATR on a 2.4%-ATR name, a completely different trade. Expressing the bar as an
 * ATR multiple makes one threshold mean one thing across the universe. `MAX_RISK_PCT`
 * survives as an absolute ceiling only, so a 10%-ATR name cannot have a 30% stop approved
 * on the grounds that 30% is "only 3 ATR".
 *
 * Deliberately NOT tested: `pctFromAth`. Transition's extension guard also blocks names
 * within 5% of their ATH, which is right there and would contradict condition 4 here — a
 * breakout to new highs IS the setup, so disqualifying a name for being near its highs
 * would gate out the thing being screened for. Extension is measured against the 20d
 * instead, which separates "broke out today" from "ran for three weeks without a pause".
 */
export function readRisk(
  closes: number[], highs: number[], lows: number[],
): RiskReading {
  const n = closes.length;
  const price = closes[n - 1];
  const empty: RiskReading = {
    stop: null, riskPct: null, riskAtr: null, atrPct: null, atrAboveSma20: null,
    stopPass: false, atrPass: false, extensionPass: false, pass: false, complete: false,
  };
  if (n < 30 || !(price > 0)) return empty;

  // Most recent confirmed pivot low that sits below price — the structural stop.
  //
  // The IMMEDIATE neighbours must be strictly higher; the wider window only has to be no
  // lower. Accepting ties throughout makes every bar of a flat stretch a "swing low", so the
  // nearest one is whatever bar happens to be last — a stop 0.1% under price that passes
  // every risk test and marks nothing. A swing low is a turn, and a turn needs a bar on each
  // side that is actually above it.
  const p = TOP_DOWN.SWING_PIVOT_BARS;
  let stop: number | null = null;
  const oldest = Math.max(p, n - 1 - TOP_DOWN.SWING_LOOKBACK);
  for (let i = n - 1 - p; i >= oldest; i--) {
    if (!(lows[i - 1] > lows[i]) || !(lows[i + 1] > lows[i])) continue;
    let isPivot = true;
    for (let k = i - p; k <= i + p; k++) {
      if (k === i || k < 0 || k >= n) continue;
      if (lows[k] < lows[i]) { isPivot = false; break; }
    }
    if (isPivot && lows[i] < price) { stop = lows[i]; break; }
  }

  const riskPct = stop !== null ? ((price - stop) / price) * 100 : null;
  const atr14 = atr(highs, lows, closes, 14);
  const atrPct = atr14 !== null ? (atr14 / price) * 100 : null;
  const sma20 = sma(closes, 20);
  const atrAboveSma20 = atr14 !== null && atr14 > 0 && sma20 !== null ? (price - sma20) / atr14 : null;

  // `stop: null` does NOT make the reading incomplete. The chart was long enough to search
  // and no confirmed swing low was found in the lookback — that is a measured answer, and
  // the right one: a name that has not paused in 40 bars has no structural stop to trade
  // against. Only the two always-measurable inputs decide `complete`, so this failure is
  // reported as "no clean risk level" rather than "could not tell".
  const riskAtr = riskPct !== null && atrPct !== null && atrPct > 0 ? riskPct / atrPct : null;

  const complete = atrPct !== null && atrAboveSma20 !== null;
  const stopPass =
    riskPct !== null && riskPct > 0 &&
    riskAtr !== null && riskAtr <= TOP_DOWN.MAX_RISK_ATR &&
    riskPct <= TOP_DOWN.MAX_RISK_PCT;
  const atrPass = atrPct !== null && atrPct >= TOP_DOWN.MIN_ATR_PCT;
  const extensionPass = atrAboveSma20 !== null && atrAboveSma20 <= TOP_DOWN.MAX_ATR_ABOVE_SMA20;

  return {
    stop: round2(stop),
    riskPct: round2(riskPct),
    riskAtr: round2(riskAtr),
    atrPct: round2(atrPct),
    atrAboveSma20: round2(atrAboveSma20),
    stopPass,
    atrPass,
    extensionPass,
    pass: complete && stopPass && atrPass && extensionPass,
    complete,
  };
}
