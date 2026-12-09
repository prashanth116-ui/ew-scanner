/** Top-down relative-strength screen — result types. */

import type { IndustryChain } from "./chain";

/** The six conditions, in the order they are evaluated. */
export type TopDownStage = "SECTOR" | "INDUSTRY" | "STOCK_RS" | "SETUP" | "EXPANSION" | "RISK";

export const TOP_DOWN_STAGES: readonly TopDownStage[] = [
  "SECTOR", "INDUSTRY", "STOCK_RS", "SETUP", "EXPANSION", "RISK",
] as const;

/**
 * Why a name did not qualify.
 *
 * `NO_INDUSTRY` and `NO_DATA` are kept distinct from the six stages because they are not
 * failures of the stock — one is a gap in the basket lists, the other a short chart. A
 * screen that reports them as ordinary rejections invites the reader to conclude the
 * evidence went against the name when it was never gathered.
 */
export type TopDownFailure = TopDownStage | "NO_INDUSTRY" | "NO_DATA";

/**
 * One rung of the cascade: is A outperforming B, and is it still doing so.
 *
 * Two facts, not one. The relative return says A beat B over the lookback; the RS line
 * sitting above its own SMA says the outperformance is current rather than a stale lead
 * banked weeks ago and since given back. Either alone admits the other's failure mode.
 */
export interface RelStrengthReading {
  /** Relative return over TOP_DOWN.REL_LOOKBACK, in percentage points. */
  rel: number | null;
  /** The slower lookback. Reported for context — deliberately not gated. */
  relSlow: number | null;
  /** Is the A/B ratio above its own SMA(TOP_DOWN.RS_SMA_PERIOD)? */
  rsAboveSma: boolean | null;
  pass: boolean;
  /** False whenever a gated input is missing — an unmeasured rung never passes. */
  complete: boolean;
}

/** Which of the three admissible setups is present, if any. */
export type SetupKind = "BREAKOUT" | "RECLAIM" | "COIL";

export interface SetupReading {
  nearBreakout: boolean | null;
  /** % below the prior BREAKOUT_LOOKBACK-bar high. Negative means price is through it. */
  pctFromBreakoutHigh: number | null;
  reclaim: boolean | null;
  barsSinceReclaim: number | null;
  coil: boolean | null;
  atrRatio5v20: number | null;
  /** Range of the last COIL_LOOKBACK bars as % of price. */
  rangePct: number | null;
  kind: SetupKind | null;
  pass: boolean;
  complete: boolean;
}

export interface ExpansionReading {
  /**
   * 5-day average volume over the 50-day average. This is the gated measure of "volume
   * expanding" — a LEVEL, because the slope version rejects the breakout bar itself.
   */
  volExpansion: number | null;
  /**
   * 5-bar regression slope of (volume / 50d average volume). Reported, not gated: it goes
   * negative immediately after the volume event a screen is looking for.
   */
  rvolSlope: number | null;
  /**
   * Slope of the stock/industry RS ratio over TOP_DOWN.RS_SLOPE_BARS, as % of the ratio
   * level per bar. This is the gated measure of "relative strength expanding".
   */
  rsSlope: number | null;
  /**
   * Rate-normalised RS acceleration (rel5/5 − rel20/20), in pp per bar. Reported for
   * context and deliberately NOT gated — see the note in `readExpansion`.
   */
  rsAccelRate: number | null;
  volumePass: boolean;
  rsPass: boolean;
  pass: boolean;
  complete: boolean;
}

export interface RiskReading {
  /**
   * Most recent confirmed swing low below price — the structural stop. Null means the
   * lookback was searched and none was found, which is a measured "no clean risk level";
   * it does NOT make the reading incomplete.
   */
  stop: number | null;
  /** Distance from price to that stop, as % of price. An absolute sanity ceiling only. */
  riskPct: number | null;
  /** That same distance in ATRs — the gated measure, so one bar means one thing. */
  riskAtr: number | null;
  atrPct: number | null;
  /** (price − SMA20) / ATR(14). How stretched the entry is. */
  atrAboveSma20: number | null;
  stopPass: boolean;
  atrPass: boolean;
  extensionPass: boolean;
  pass: boolean;
  complete: boolean;
}

export interface TopDownCandidate {
  symbol: string;
  name: string;
  price: number;
  chain: IndustryChain;
  /** Rung 1 — sector vs SPY. Shared by every name in the sector. */
  sector: RelStrengthReading;
  /** Rung 2 — industry vs its sector. Shared by every name in the industry. */
  industry: RelStrengthReading;
  /** Rung 3 — stock vs its industry ETF. */
  stock: RelStrengthReading;
  setup: SetupReading;
  expansion: ExpansionReading;
  risk: RiskReading;
  qualifies: boolean;
  /** The FIRST condition that failed, so a near-miss says what to watch. */
  failedAt: TopDownFailure | null;
  /** How many of the six passed. Ranks near-misses; never a score. */
  conditionsMet: number;
}

/** One industry's verdict on rungs 1-2, before any stock is looked at. */
export interface IndustryGate {
  industryEtf: string;
  industryName: string;
  sectorEtf: string;
  sectorName: string;
  sector: RelStrengthReading;
  industry: RelStrengthReading;
  /** Both rungs cleared, so this industry's members are worth fetching. */
  open: boolean;
  memberCount: number;
  /** Members that survived the liquidity pre-gate and were actually screened. */
  screenedCount: number;
}

export interface TopDownResult {
  asOf: string;
  benchmark: string;
  /** Every industry considered, whether or not it opened. The cascade, made visible. */
  industries: IndustryGate[];
  /** Names clearing all six conditions, best relative strength vs industry first. */
  qualified: TopDownCandidate[];
  /** Names that failed exactly one condition, so the watchlist is one fact away. */
  nearMisses: TopDownCandidate[];
  /**
   * Every screened name with its full readings. Populated only when explicitly requested.
   *
   * Exists so the thresholds can be argued with. `TOP_DOWN`'s numbers are stated starting
   * points, not fitted ones, and a screen whose rejections are invisible cannot be
   * calibrated — the only observable would be how many names it returned, which is exactly
   * the pressure that loosens a gate until it admits something.
   */
  allScreened?: TopDownCandidate[];
  diagnostics: {
    sectorsChecked: number;
    sectorsPassing: number;
    industriesChecked: number;
    industriesOpen: number;
    stocksScreened: number;
    /**
     * How many screened names stopped at each condition, plus `PASSED`.
     *
     * Without this a result of zero is unreadable: a narrow tape and a broken gate both
     * render as an empty board. The histogram distinguishes them — "22 of 25 stopped at
     * SETUP" is a market observation, "25 of 25 stopped at RISK" is a bug.
     */
    failedAtCounts: Record<string, number>;
    /** Industry baskets that roll up to a sector but list no members, so contribute nothing. */
    industriesWithoutMembers: string[];
    /**
     * Root sectors with no screenable industry beneath them.
     *
     * Names in these sectors can NEVER qualify — rung 2 has nothing to evaluate. Reported so
     * an empty result is not read as "nothing in Staples looked good" when the truth is
     * "Staples was never screened". Fixing it means adding an industry basket with members,
     * not loosening a threshold.
     */
    sectorsWithoutIndustries: string[];
    chartsFetched: number;
    truncated: boolean;
  };
}
