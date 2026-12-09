/**
 * Centralized threshold configuration for the sector rotation system.
 * All scoring breakpoints, regime thresholds, and quality gates in one place.
 */

// ── Regime Classification ──

export const REGIME = {
  /** VIX below this = RISK_ON (when not rising) */
  VIX_RISK_ON: 18,
  /** VIX above this = RISK_OFF */
  VIX_RISK_OFF: 25,
  /** VIX above this = high confidence RISK_OFF */
  VIX_EXTREME: 30,
  /** Adaptive VIX low bound: minimum for 25th percentile clamp */
  VIX_ADAPTIVE_LOW_MIN: 12,
  /** Adaptive VIX low bound: maximum for 25th percentile clamp */
  VIX_ADAPTIVE_LOW_MAX: 22,
  /** Adaptive VIX high bound: minimum for 75th percentile clamp */
  VIX_ADAPTIVE_HIGH_MIN: 20,
  /** Adaptive VIX high bound: maximum for 75th percentile clamp */
  VIX_ADAPTIVE_HIGH_MAX: 35,
  /** Extreme VIX multiplier below adaptive low (confidence boost) */
  VIX_EXTREME_LOW_MULT: 0.8,
  /** Extreme VIX multiplier above adaptive high (confidence boost) */
  VIX_EXTREME_HIGH_MULT: 1.2,
  /** Regime alignment score bonus for favored sectors */
  ALIGNED_BONUS: 5,
  /** Regime alignment penalty for avoid sectors */
  MISALIGNED_PENALTY: -3,
  /** Confidence boost for extreme VIX/yield */
  CONFIDENCE_BOOST_LARGE: 15,
  /** Confidence boost for moderate confirming signals */
  CONFIDENCE_BOOST_SMALL: 10,
  /** VIX change over 5d to classify as rising/falling */
  VIX_SLOPE_THRESHOLD: 2,
  /** Yield above this + DXY rising = INFLATIONARY */
  YIELD_INFLATIONARY: 4.5,
  /** Yield above this = high confidence INFLATIONARY */
  YIELD_EXTREME: 5,
  /** DXY absolute point change over 20d to classify as rising/falling (not percentage — DXY trades ~90-110) */
  DXY_TREND_THRESHOLD: 1,
  /** Cross-asset acceleration threshold for regime enhancement */
  CROSS_ASSET_ACCEL: 2,
  /** Strong cross-asset acceleration for regime override */
  CROSS_ASSET_STRONG_ACCEL: 5,
  /** Cross-asset falling threshold for MIXED→RISK_ON upgrade */
  CROSS_ASSET_STRONG_FALLING: -3,
  /** Confidence penalty for missing TNX or DXY data (per missing source) */
  MISSING_DATA_PENALTY: 10,
} as const;

// ── Composite Scoring ──

export const COMPOSITE = {
  /** Sector composite >= this = actionable tier */
  ACTIONABLE_THRESHOLD: 60,
  /** Hysteresis buffer: sectors with positive acceleration get this buffer on the actionable threshold */
  ACTIONABLE_HYSTERESIS: 2,
  /** Sector composite >= this = watch tier */
  WATCH_THRESHOLD: 40,
  /** Weight redistribution base: momentum, accel, mansfield, cmf, breadth, smartMoney */
  BASE_WEIGHTS: {
    momentum: 25,
    acceleration: 15,
    mansfield: 20,
    cmf: 15,
    breadth: 15,
    smartMoney: 10,
  },
  /** Fixed floor for acceleration normalization (replaces min-max) */
  ACCEL_NORM_FLOOR: -10,
  /** Fixed ceiling for acceleration normalization (replaces min-max) */
  ACCEL_NORM_CEILING: 10,
} as const;

// ── Rotation Turn (dated RS inflection, separate from the RRG quadrant) ──

/**
 * Thresholds for `computeRotationTurn()`. These date a turn; they do NOT score or gate
 * anything, and the quadrant is deliberately left alone — see the header of
 * `rotation-turn.ts` for the measurement that settled that.
 *
 * FAST_SMA 20 / SLOW_SMA 50 were picked from the eleven-rule sweep as the pair with the
 * least-bad whipsaw profile among triggers fast enough to be useful: the 50d confirmation
 * cut 5-session reverts from 60.5% (20d alone) to 57.1% and dated SMH at 09-18 rather
 * than 09-04, which was a false start. Raising MIN_HOLD_SESSIONS to 3 cuts reverts
 * further (33.9%) at the cost of pushing SMH out to 09-09 on a failed reclaim, so the
 * hold is left at 1 and the failures are reported instead via `priorFailedAttempts`.
 */
export const ROTATION_TURN = {
  /** RS-line SMA whose reclaim dates the turn. */
  FAST_SMA: 20,
  /** RS-line SMA whose reclaim confirms it. */
  SLOW_SMA: 50,
  /** Window for the RS extreme and the failed-attempt count. */
  LOOKBACK_BARS: 60,
  /** Sessions the reclaim must hold to be reported. 1 = reported on the reclaim session. */
  MIN_HOLD_SESSIONS: 1,
  /** How far back to date the quadrant's agreement. Older than this reads as not caught up. */
  QUADRANT_SCAN_BARS: 40,
  /** Beyond this age a turn is no longer news — flagged `stale`. */
  MAX_TURN_AGE_BARS: 30,
  /**
   * Consecutive rising sessions (with the gap to FAST_SMA narrowing on each) required for
   * TURN_FORMING — the pre-reclaim anticipation stage.
   *
   * 2 is what was measured, and it is what fires SMH on 2026-09-16 rather than 09-17.
   * The cost, board-wide: 12.7 alerts/week, under half followed by an actual reclaim
   * within 5 sessions, forward returns at or fractionally below an unconditional control
   * on every horizon from 3 to 20 days. Raising it to 3 cuts volume to 4.0/week but stops
   * firing on 09-16 at all, which defeats the purpose. So: 2, shipped as a watchlist
   * stage and never as a position signal.
   */
  FORMING_RISING_SESSIONS: 2,
} as const;

/**
 * Baskets where an RS turn has been MEASURED not to lead anywhere. Suppressed from turn
 * alerts.
 *
 * `scripts/rotation-backtest/11-per-sector.mjs`, 18 baskets, ~2 years to 2026-08-27. The
 * maturation rate — the share of turns reaching a full gate+screen TRADE within 10
 * sessions — ranges from 39% to 0%, and the pooled results of stages 5-10 hid it entirely:
 *
 *   works    AIQ 39 · SMH 38 · XLY 32 · IGV 30 · XLI 27 · XLF 22 · XLK 20
 *   weak     XLV 17 · IYT 16 · XBI 14 · ITA 11
 *   dead     XLC 5 · XLU 5 · XLB 5 · XLE 4 · XRT 4 · XLP 0 · XLRE 0
 *
 * XLP, XLRE, XLE, XLU and ITA produced ZERO turns with 3+ qualifying names in two years,
 * across 17-24 turn events each. The alert fires there and nothing ever comes of it.
 *
 * The cause is MIN_ATR_PCT doing what the entry screen intends — staples, utilities,
 * REITs, materials, energy and retail do not hold enough 3%-ATR names to ever field three
 * qualifying members. Correct for the screen, and it makes the turn alert noise in those
 * sectors.
 *
 * RESOLVED — maturation is the right outcome here, because the members are what gets
 * traded, never the ETF. Stage 12 measured that this list disagrees with ETF forward
 * return (XBI +1.11% and ITA +0.87% are suppressed; XLY -0.88% and XLI -0.40% are not),
 * which would matter if the basket itself were ever the position. It is not. Do not
 * rebuild this list on ETF return without that changing first.
 *
 * This suppresses only baskets MEASURED to fail, never merely unmeasured ones: a thin
 * sub-sector basket absent from the study (ARKX, UFO, the theme ETFs) keeps its alert,
 * because "we did not measure it" is not evidence of failure. Re-run stage 11 before
 * editing this list.
 */
export const TURN_WEAK_BASKETS: ReadonlySet<string> = new Set([
  "XLV", "IYT", "XBI", "ITA",                       // 11-17% — marginal
  "XLC", "XLU", "XLB", "XLE", "XRT", "XLP", "XLRE", // 0-5% — dead
]);

// ── Rotation Detection ──

export const ROTATION = {
  /** Dispersion index above this = rotation active */
  DISPERSION_ACTIVE: 4,
  /** Moderate dispersion threshold (needs sector spread > 8% to confirm) */
  DISPERSION_MODERATE: 2,
  /** Sector spread above this + moderate dispersion = rotation active */
  SECTOR_SPREAD_THRESHOLD: 8,
  /** Signal count threshold to start/end rotation */
  SIGNAL_START: 2,
  /** Consecutive low-signal days to end rotation */
  SIGNAL_END_DAYS: 3,
  /** Lookback for "no prior signals" check */
  SIGNAL_LOOKBACK: 5,
  /** Volume surge multiplier */
  VOLUME_SURGE: 1.5,
  /** Minimum rotation days before considered real (not false start) */
  MIN_ROTATION_DAYS: 5,
  /** RS SMA short period for rotation tracker golden cross */
  RS_SMA_SHORT: 10,
  /** RS SMA long period for rotation tracker golden cross */
  RS_SMA_LONG: 30,
  /** Minimum aligned bars required for rotation signal computation */
  MIN_ALIGNED_BARS: 50,
  /** Batch size for stock chart fetches in rotation tracker */
  TRACKER_BATCH_SIZE: 15,
  /** Delay (ms) between stock chart fetch batches in rotation tracker */
  TRACKER_BATCH_DELAY: 200,
  /** Days threshold for EARLY timing classification (inclusive) */
  EARLY_TIMING_DAYS: 7,
  /** Days above which timing is DELAYED */
  DELAYED_TIMING_DAYS: 15,
  /** Minimum avg signalCount across history for sustained rotation */
  MIN_AVG_SIGNAL_COUNT: 1.0,
  /** Rolling window for volume trend check (days) */
  VOLUME_TREND_LOOKBACK: 5,
  /** Minimum spike days within lookback to fire volume signal */
  VOLUME_TREND_MIN_DAYS: 2,
  /** Volume SMA period for volume surge calculation */
  VOLUME_SMA_PERIOD: 20,
  /** Price SMA period for price breakout calculation */
  PRICE_SMA_PERIOD: 50,
  /** Min consecutive strong-signal days for slow-burn detection */
  SLOW_BURN_MIN_DAYS: 10,
  /** Days to suppress RS golden cross when RRG quadrant disagrees */
  QUADRANT_GUARD_DAYS: 5,
  /**
   * Lift the quadrant guard when the dated RS turn is UP and confirmed.
   *
   * The guard treats RS strength that disagrees with the quadrant as noise, but the
   * quadrant trails the RS line by 3-5 sessions by construction, so it suppresses the
   * true signal during precisely the window a rotation starts. Only the last
   * QUADRANT_GUARD_DAYS bars are affected, so this changes how soon a live rotation is
   * recognised and not the start date any event is eventually dated from — ENTRY_SCREEN
   * still measures on the same bar the calibration study used.
   */
  QUADRANT_GUARD_RESPECTS_TURN: true,
  /** Max active rotations returned */
  MAX_ACTIVE_ROTATIONS: 15,
  /** Days above which timing is MATURE (beyond DELAYED) */
  MATURE_TIMING_DAYS: 30,
  /** CMF threshold for amber health indicator (below 0 but above this = amber, below = red) */
  HEALTH_CMF_AMBER: -0.05,
  /** Acceleration threshold for amber health indicator (below 0 but above this = amber, below = red) */
  HEALTH_ACCEL_AMBER: -0.3,
} as const;

// ── Stock Quality Gates ──

export const QUALITY_GATES = {
  /** Minimum stock price ($) */
  MIN_PRICE: 15,
  /** Maximum stock price ($) — excludes ultra-high-price stocks (except Semiconductors) */
  MAX_PRICE: 1000,
  /** Minimum market cap ($) */
  MIN_MARKET_CAP: 10_000_000_000,
  /** Minimum average daily dollar volume ($) */
  MIN_DOLLAR_VOLUME: 200_000_000,
  /** Minimum average daily volume */
  MIN_AVG_VOLUME: 1_000_000,
  /** Maximum volume spike ratio (high to allow breakout days; crypto uses 10) */
  MAX_VOLUME_SPIKE: 10,
  /** Maximum % extension above 200d SMA */
  MAX_EXTENSION_PCT: 80,
  /** Minimum institutional ownership % (low threshold: ADRs report artificially low via Yahoo) */
  MIN_INSTITUTIONAL_PCT: 5,
  /** RS accel threshold for turnaround signal */
  TURNAROUND_RS_ACCEL: 0.5,
  /** Volume ratio for turnaround confirmation */
  TURNAROUND_VOL_RATIO: 1.0,
  /** Max deviation from ETF return (±%) — wide to allow sector leaders to diverge */
  MAX_ETF_DEVIATION: 60,
  /** Reject stocks with null market cap (aligns with PreRun treating null as 0) */
  REJECT_NULL_MARKET_CAP: true,
  /** Apply SCAN_EXCLUSIONS to sector rotation stock enrichment + rotation tracker */
  APPLY_SCAN_EXCLUSIONS: true,
} as const;

// ── Conviction Scoring ──

export const CONVICTION = {
  /** RS acceleration >= this = strong catch-up signal */
  STRONG_RS_ACCEL: 3.0,
  /** Volume ratio >= this = above-average volume signal */
  HIGH_VOL_RATIO: 1.2,
  /** Sector composite >= this = conviction signal */
  HIGH_COMPOSITE: 70,

  /** Weighted signal values (structural signals worth more than tactical) */
  SIGNAL_WEIGHTS: {
    /** Sector in IMPROVING/LEADING quadrant (structural) */
    sectorQuadrant: 1.5,
    /** Sector composite >= 70 (structural) */
    sectorComposite: 1.5,
    /** Stock is TURNAROUND/LEADER (structural) */
    stockCategory: 1.0,
    /** RS acceleration >= 3.0 (tactical) */
    rsAccel: 1.0,
    /** Sector has stealth accumulation (structural) */
    sectorStealth: 1.0,
    /** Volume ratio >= 1.2 (tactical) */
    volumeRatio: 0.5,
  },
  /** Volume ratio floor for stealth conviction credit */
  STEALTH_VOL_FLOOR: 0.8,
  /** Phase penalty: subtracted from weighted score when P4_EXHAUSTING */
  PHASE_P4_PENALTY: 1.5,
  /** Weighted score >= this = HIGH */
  WEIGHTED_HIGH: 4.0,
  /** Weighted score >= this = MEDIUM */
  WEIGHTED_MEDIUM: 2.5,
} as const;

// ── Leadership Health ──

export const LEADERSHIP = {
  /** Score >= this = "Broad & Healthy" */
  BROAD_HEALTHY: 80,
  /** Score >= this = "Healthy" */
  HEALTHY: 65,
  /** Score >= this = "Narrowing" */
  NARROWING: 50,
  /** Score >= this = "Narrow" */
  NARROW: 35,
  /** MAGS-IWM spread > this = megaCapDominant */
  MEGA_CAP_SPREAD: 25,
  /** IWM composite must be within this of MAGS for broadening */
  BROADENING_GAP: 20,
} as const;

// ── Risk Flags ──

export const RISK_FLAGS = {
  /** Data quality below this % = flag */
  LOW_DATA_QUALITY: 50,
  /** Score delta must exceed this to be a "mover" */
  SCORE_MOVER_DELTA: 3,
  /** Dispersion change must exceed this to flag */
  DISPERSION_CHANGE: 2,
  /** Panic rotation: dispersion above this + RISK_OFF */
  PANIC_DISPERSION: 10,
  /** Cross-asset acceleration threshold for risk-off signal */
  CROSS_ASSET_RISK_OFF_ACCEL: 2,
  /** Rotation velocity threshold for rollover risk */
  HIGH_ROTATION_VELOCITY: 1.5,
  /** Acceleration threshold for rollover (negative) */
  ROLLOVER_ACCEL: -2,
  /** Leadership health score below this = risk flag */
  NARROW_LEADERSHIP: 50,
  /** Hysteresis buffer for posture narrow-leadership gate (score must drop below NARROW_LEADERSHIP - buffer to trigger) */
  NARROW_LEADERSHIP_BUFFER: 3,
  /** Leadership health score below this = high severity flag */
  DETERIORATING_LEADERSHIP: 35,
  /** Signal decline threshold: avg signal count drop to flag declining signals */
  SIGNAL_DECLINE_THRESHOLD: 0.5,
} as const;

// ── Posture Thresholds ──

export const POSTURE = {
  /** Minimum HIGH/MODERATE conviction rotations for AGGRESSIVE */
  AGGRESSIVE_MIN_ROTATIONS: 2,
  /** Minimum dispersion for AGGRESSIVE */
  AGGRESSIVE_MIN_DISPERSION: 5,
  /** Minimum HIGH/MODERATE rotations for SELECTIVE */
  SELECTIVE_MIN_ROTATIONS: 1,
  /** Minimum LEADING/IMPROVING sectors for SELECTIVE (alternative) */
  SELECTIVE_MIN_SECTORS: 3,
} as const;

// ── Smart Money Composite ──

export const SMART_MONEY = {
  /** Points for any insider buying activity */
  INSIDER_ANY: 25,
  /** Bonus points for 3+ insider buys */
  INSIDER_HEAVY: 10,
  /** Put/call ratio below this = bullish options flow */
  BULLISH_PCR: 0.7,
  /** Points for bullish options flow */
  PCR_SCORE: 25,
  /** Points for unusual ETF volume */
  UNUSUAL_VOLUME: 20,
  /** Points for earnings beat majority */
  EARNINGS_BEAT: 20,
  /** Minimum earnings beat % to score */
  EARNINGS_BEAT_MIN_PCT: 50,
} as const;

// ── Top Stock Scoring ──

export const TOP_STOCK_WEIGHTS = {
  /** Weight for final pre-run score */
  FINAL_SCORE: 0.4,
  /** Weight for J-score (normalized to 12-pt scale) */
  SCORE_J: 0.2,
  /** Weight for K-score (normalized to 12-pt scale) */
  SCORE_K: 0.2,
  /** Score normalization multiplier for J/K */
  JK_MULTIPLIER: 12,
  /** Weight for insider buying signal */
  INSIDER: 0.1,
  /** Points awarded for insider buying */
  INSIDER_POINTS: 10,
  /** Weight for bullish options flow signal */
  PCR: 0.1,
  /** Points awarded for bullish PCR */
  PCR_POINTS: 10,
  /** RS percentile threshold for bonus */
  RS_PERCENTILE_THRESHOLD: 80,
  /** Bonus points for top RS percentile */
  RS_BONUS: 3,
  /** Final score >= this = "High score" reason */
  HIGH_SCORE_THRESHOLD: 19,
  /** pctFromBaseHigh < this = "Near breakout" reason */
  NEAR_BREAKOUT_PCT: 10,
} as const;

// ── Stock Classification ──

export const CLASSIFICATION = {
  /** Volume ratio >= this for LEADER classification */
  LEADER_VOL_RATIO: 1.0,
  /** RS accel >= this = "strong catch-up" description */
  RS_DESC_STRONG: 3.0,
  /** RS accel >= this = "moderate" description */
  RS_DESC_MODERATE: 0.5,
  /** RS accel >= this = "neutral" description (below = "decelerating") */
  RS_DESC_NEUTRAL: -0.5,
  /** Phase P2_TURNAROUND: pctFrom50ma lower bound */
  P2_PCT_LOW: -5,
  /** Phase P2_TURNAROUND: pctFrom50ma upper bound */
  P2_PCT_HIGH: 3,
  /** Phase P2_TURNAROUND: minimum RS accel */
  P2_RS_ACCEL: 0.5,
  /** Phase P2_TURNAROUND: minimum volume ratio */
  P2_VOL_RATIO: 1.2,
  /** Phase P3_TRENDING: pctFrom50ma lower bound */
  P3_PCT_LOW: 3,
  /** Phase P3_TRENDING: minimum volume ratio (weak-volume stocks shouldn't be P3) */
  P3_MIN_VOL_RATIO: 0.7,
  /** Phase P4_EXHAUSTING: RS accel threshold (negative) */
  P4_RS_ACCEL: -2.0,
  /** Phase P4_EXHAUSTING: sector accel threshold (negative) */
  P4_SECTOR_ACCEL: -3,
} as const;

// ── Sector Scoring Signals ──

export const SCORING_SIGNALS = {
  /** CMF positive count >= this out of 20 bars = flow/price divergence */
  FLOW_DIVERGENCE_MIN_POSITIVE: 15,
  /** ROC must be below this (negative) for flow/price divergence — filters near-zero noise */
  FLOW_DIVERGENCE_ROC_THRESHOLD: -1,
  /** Breadth % > this + declining ETF = breadth divergence */
  BREADTH_DIVERGENCE_PCT: 50,
  /**
   * Minimum constituents with a resolvable price + SMA before a breadth
   * percentage is meaningful. Below this a stock-bearing basket reports
   * breadthPct: null and the composite reweights, rather than falling back to
   * the ETF sigmoid — that proxy is derived from the ETF's own price and would
   * double-count momentum, which already carries 25% of the composite.
   */
  BREADTH_MIN_CONSTITUENTS: 5,
  /** ROC20d < this + positive accel = acceleration inflection (flat-to-negative) */
  ACCEL_INFLECTION_ROC_MAX: 0,
  /** Minimum leading indicators for stealth accumulation */
  STEALTH_MIN_SIGNALS: 2,
  /** Trend classification breakpoints: strong up */
  TREND_STRONG_UP: 3,
  /** Trend classification: mild up */
  TREND_MILD_UP: 1,
  /** Trend classification: mild down (below this = strong down) */
  TREND_MILD_DOWN: -1,
  /** Trend classification: strong down */
  TREND_STRONG_DOWN: -3,
  /** Pair analysis: ratio change > this = Risk-On */
  PAIR_RISK_ON: 1,
  /** Pair analysis: ratio change < this = Risk-Off */
  PAIR_RISK_OFF: -1,
  /** Momentum composite weights (graduated: less short-term whipsaw, more medium-term stability) */
  MOMENTUM_WEIGHTS: { roc63: 0.35, roc126: 0.25, roc189: 0.25, roc252: 0.15 },
  /** Sigmoid exponent for ETF breadth proxy */
  SIGMOID_EXPONENT: 0.4,
  /** OBV normalized slope threshold for accumulation/distribution */
  OBV_SLOPE_THRESHOLD: 0.01,
  /** RRG quadrant dead zone: when both axes are within ±this of 100, use momentum as tiebreaker */
  RRG_DEAD_ZONE: 0.5,
} as const;

// ── Rotation Lifecycle ──

export const ROTATION_LIFECYCLE = {
  /** Days active > this = EXHAUSTING (hard cutoff) */
  EXHAUSTING_DAYS: 30,
  /** Days active > this = soft EXHAUSTING zone (only if health confirms) */
  EXHAUSTING_SOFT_DAYS: 25,
  /** Days active <= this = EARLY */
  EARLY_MAX_DAYS: 5,
  /** Days active <= this = MATURING (above = LATE) */
  MATURING_MAX_DAYS: 15,
  /** Days to look back for "recently ended" rotations */
  RECENTLY_ENDED_DAYS: 14,
} as const;

// ── Rotation Conviction ──

export const ROTATION_CONVICTION = {
  /** Score >= this = HIGH conviction */
  HIGH: 6,
  /** Score >= this = MODERATE conviction */
  MODERATE: 3,
  /** Score >= this = LOW conviction (below = EXIT) */
  LOW: 0,
  /** Acceleration > this = strong acceleration (2 pts) */
  STRONG_ACCEL: 1,
  /** CMF > this = strong inflow (2 pts) */
  STRONG_CMF: 0.1,
  /** Turnaround candidate: volume vs avg threshold (rotation tracker) */
  TURNAROUND_VOL: 0.8,
} as const;

// ── Sub-Sector Divergence ──

export const SUB_SECTOR = {
  /** Score delta > this = sub-sector leading/lagging signal */
  DIVERGENCE_THRESHOLD: 10,
} as const;

// ── Crypto Quality Gates ──

export const CRYPTO_QUALITY_GATES = {
  /** Minimum market cap ($) */
  MIN_MARKET_CAP: 50_000_000,
  /** Minimum dollar volume ($) */
  MIN_DOLLAR_VOLUME: 500_000,
  /** Maximum volume spike ratio */
  MAX_VOLUME_SPIKE: 10.0,
  /** Maximum % extension above 200-SMA (wider than equity — crypto routinely extends 200%+) */
  MAX_EXTENSION_PCT: 200,
  /** Minimum volume-to-market-cap ratio (liquidity depth) */
  MIN_VOL_TO_MCAP: 0.001,
  /** Extreme decline threshold (% below 200-SMA) */
  EXTREME_DECLINE_PCT: -50,
  /** Conviction signals >= this = HIGH in regime reclassification */
  CONVICTION_HIGH_SIGNALS: 4,
  /** Conviction signals >= this = MEDIUM in regime reclassification */
  CONVICTION_MEDIUM_SIGNALS: 2,
} as const;

// ── Extension Tiers ──

export const EXTENSION_TIERS = {
  /** % from 200d SMA for MODERATE_EXTENSION ceiling */
  MODERATE_CEILING: 100,
  /** % from 200d SMA for HIGH_EXTENSION ceiling (also must be ≤15% from 50d SMA) */
  HIGH_CEILING: 150,
  /** Max % from 50d SMA for HIGH tier */
  HIGH_MAX_FROM_50: 15,
} as const;

// ── Pre-Runner Radar ──

export const PRERUNNER = {
  /** RS accel cap for normalization (above = full marks) */
  RS_ACCEL_MAX: 6,
  /** Volume ratio cap for normalization */
  VOL_RATIO_MAX: 2.0,
  /** Volume ratio floor for normalization */
  VOL_RATIO_FLOOR: 0.5,
  /** Bonus when RS direction is improving */
  RS_IMPROVING_BONUS: 5,
  /** Minimum composite score to qualify */
  MIN_SCORE: 55,
  /** Max candidates in UI panel */
  MAX_UI_CANDIDATES: 20,
  /** Max in Telegram alert */
  MAX_TELEGRAM_CANDIDATES: 5,

  /** Leader scoring weights (sum = 100) */
  LEADER_RS_WEIGHT: 30,
  LEADER_SECTOR_WEIGHT: 25,
  LEADER_VOLUME_WEIGHT: 15,
  LEADER_CONVICTION_WEIGHT: 15,
  LEADER_REGIME_WEIGHT: 5,
  LEADER_MOMENTUM_WEIGHT: 10,

  /** Turnaround scoring weights (sum = 100) */
  TURNAROUND_RS_WEIGHT: 35,
  TURNAROUND_LIFECYCLE_WEIGHT: 20,
  TURNAROUND_VOLUME_WEIGHT: 15,
  TURNAROUND_SECTOR_WEIGHT: 15,
  TURNAROUND_REGIME_WEIGHT: 5,
  TURNAROUND_MOMENTUM_WEIGHT: 10,

  /** Blend factor for sector composite vs quadrant (0 = pure quadrant, 1 = pure composite) */
  SECTOR_COMPOSITE_BLEND: 0.5,

  /** Outperformance bonus: cap and scale for ret20d > 0 */
  OUTPERFORMANCE_BONUS_CAP: 5,
  OUTPERFORMANCE_SCALE: 10,

  /** Turnaround conviction: RS accel blend factor (vs lifecycle score) */
  TURNAROUND_CONVICTION_RS_BLEND: 0.4,
  /** Turnaround conviction breakpoints */
  TURNAROUND_CONVICTION_HIGH: 0.7,
  TURNAROUND_CONVICTION_MEDIUM: 0.4,

  /** Momentum normalization range: ret% mapped to [0,1] */
  MOMENTUM_RANGE_MIN: -10,
  MOMENTUM_RANGE_MAX: 10,

  /** Quadrant score mapping (used for sector health component) */
  QUADRANT_SCORES: { LEADING: 25, IMPROVING: 20, WEAKENING: 8, LAGGING: 0 } as Record<string, number>,

  /** Lifecycle score mapping (used for turnaround lifecycle component) */
  LIFECYCLE_SCORES: { EARLY: 20, MATURING: 15, LATE: 5, EXHAUSTING: 0 } as Record<string, number>,

  /** Conviction component normalization (maps stock conviction level to 0-1 score) */
  CONVICTION_SCORES: { HIGH: 1, MEDIUM: 0.7, WATCH: 0.3 } as Record<string, number>,
} as const;

// ── Crypto Rotation Weights ──

export const CRYPTO_WEIGHTS = {
  MOMENTUM: 30,
  ACCELERATION: 20,
  MANSFIELD: 25,
  CMF: 25,
} as const;

// ── Crypto Regime Classification ──

export const CRYPTO_REGIME_THRESHOLDS = {
  /** BTC realized vol below this = low volatility (favors RISK_ON) */
  BTC_VOL_LOW: 60,
  /** BTC realized vol above this = high volatility (favors RISK_OFF) */
  BTC_VOL_HIGH: 80,
  /** BTC dominance delta above this = "rising" */
  DOMINANCE_DELTA_RISING: 2,
  /** BTC dominance delta below this = "falling" */
  DOMINANCE_DELTA_FALLING: -2,
  /** Market trend median threshold (rising/falling) */
  MARKET_TREND_THRESHOLD: 3,
  /** RISK_ON confidence: BTC vol below this = strong signal */
  CONFIDENCE_VOL_STRONG: 50,
  /** RISK_ON confidence: total market momentum above this = signal */
  CONFIDENCE_MOMENTUM_POSITIVE: 5,
  /** RISK_OFF confidence: BTC vol above this = strong signal */
  CONFIDENCE_VOL_EXTREME: 90,
  /** RISK_OFF confidence: total market momentum below this = signal */
  CONFIDENCE_MOMENTUM_NEGATIVE: -5,
  /** Alt-season dispersion threshold */
  ALT_SEASON_DISPERSION: 8,
} as const;

// ── Crypto Brief Thresholds ──

export const CRYPTO_BRIEF = {
  /** BTC vol above this triggers risk flags and posture downgrades */
  BTC_VOL_SPIKE: 80,
  /** Dispersion above this = eligible for AGGRESSIVE posture */
  AGGRESSIVE_DISPERSION: 5,
  /** Composite score >= this for actionable crypto sector classification */
  ACTIONABLE_COMPOSITE: 55,
  /** Dispersion above this = panic rotation flag when RISK_OFF */
  PANIC_DISPERSION: 10,
  /** Bias score: dispersion above this = bullish signal */
  BIAS_DISPERSION_HIGH: 6,
  /** Bias score: dispersion below this = bearish signal */
  BIAS_DISPERSION_LOW: 2,
  /** Regime confidence below this numeric value = cap posture at SELECTIVE */
  LOW_CONFIDENCE_THRESHOLD: 50,
  /** BTC % from 50MA above/below this = bullish/bearish bias signal */
  BTC_RETURN_THRESHOLD: 5,
  /** Sector leading/lagging count difference above this = bias signal */
  SECTOR_BALANCE_THRESHOLD: 2,
} as const;

// ── Sector Comparison ──

export const COMPARISON = {
  /** Score delta > this = sector improved/declined in comparison view */
  CHANGE_THRESHOLD: 2,
} as const;

// ── Pre-Market Bias Scoring ──

export const PREMARKET_SCORING = {
  /** Posture points */
  POSTURE_AGGRESSIVE: 3,
  POSTURE_SELECTIVE: 1,
  POSTURE_DEFENSIVE: -2,
  POSTURE_CASH: -4,
  /** Regime points */
  REGIME_RISK_ON: 2,
  REGIME_RISK_OFF: -2,
  REGIME_INFLATIONARY: -1,
  REGIME_MIXED: 0,
  /** Default VIX bounds when regime data is unavailable */
  DEFAULT_VIX_BOUNDS: { low: 17, high: 20 },
  /** Bias label thresholds */
  STRONG_BULL: 6,
  LEAN_BULL: 2,
  NEUTRAL: -1,
  LEAN_BEAR: -5,
  /** Futures direction threshold — abs(changePct) below this = "flat" */
  SIGN_THRESHOLD: 0.1,
  /** VIX daily change threshold for rising/falling classification (%) */
  VIX_DIRECTION_PCT: 3,
  /** Minimum magnitude for equity average to count as directional */
  EQUITY_DIRECTION_THRESHOLD: 0.1,
  /** Suspicious rally — futures avg above this during high VIX */
  SUSPICIOUS_RALLY_THRESHOLD: 0.3,
  /** Magnitude gate — avg absolute change below this = Neutral */
  MAGNITUDE_GATE: 0.08,
  /** Majority weight ratio — one side must outweigh by this factor */
  MAJORITY_RATIO: 1.5,
  /** Tiebreaker threshold for even-split bias */
  TIEBREAKER_THRESHOLD: 0.15,
  /** Minimum median deviation to flag asset-to-avoid (pp) */
  AVOID_MIN_DEVIATION: 0.15,
} as const;

// -- Rotation Entry Screen --

/**
 * Thresholds for the two-stage rotation entry screen (see entry-screen.ts).
 *
 * Calibrated over 78 rotation events across 18 sector ETFs, Mar 2025 - Jul 2026,
 * with a 20 trading-day hold. Result at these settings: fires on 8 of 78
 * rotations, 57 names, 89.5% positive, 8 of 8 rotations profitable, mean +17.0%.
 *
 * MIN_QUALIFYING is the load-bearing one: 1 qualifying name ran 57% positive and
 * 2 ran 30%, against 87% for 3 or more.
 *
 * MIN_ATR_PCT is deliberately ABSOLUTE, not a basket rank. A rank forces the same
 * fraction on every sector - 40% of IGV and 40% of XLU - when IGV has ~46 members
 * clearing 3% ATR and XLU has ~4. The absolute floor lets the position count scale
 * with the sector's real opportunity set, and MIN_QUALIFYING removes the low-vol
 * baskets rather than letting them contribute their two most erratic names.
 */
export const ENTRY_SCREEN = {
  /** Rotation gate: % of sector members above their own 50d SMA */
  MIN_BREADTH_PCT: 60,
  /** Rotation gate: ETF Chaikin Money Flow (20) must exceed this */
  MIN_CMF: 0,
  /** Rotation gate: ETF 20d acceleration must exceed this */
  MIN_ACCEL: 0,
  /** Stock screen: minimum ATR as % of price. Below ~3% a swing does not clear its own slippage. */
  MIN_ATR_PCT: 3.0,
  /** Stock screen: keep names in the top this fraction of the basket by 20d return */
  RET20_TOP_FRACTION: 0.5,
  /** Veto: skip the rotation entirely below this many qualifying names */
  MIN_QUALIFYING: 3,
  /** Validated holding period, in trading days */
  HOLD_DAYS: 20,
} as const;

/**
 * Top-down relative-strength screen (`src/lib/topdown/`).
 *
 * Six conditions, all required: sector > SPY, industry > sector, stock > industry,
 * a setup (breakout / reclaim / coil), volume AND relative strength expanding, and a
 * clean risk level. See `src/lib/topdown/screen.ts` for why each is shaped as it is.
 *
 * ⚠️ NOT CALIBRATED. Every number below is a stated starting point, not a fitted one —
 * no forward-return study stands behind this screen yet. Do not read a pass as an edge,
 * and do not tune these against a backtest without recording the run, the way
 * ENTRY_SCREEN's numbers are tied to `scripts/rotation-backtest/`.
 */
export const TOP_DOWN = {
  /** Relative return over this many bars must be positive at every rung. */
  REL_LOOKBACK: 20,
  /** Second, slower relative-return lookback, reported but not gated. */
  REL_LOOKBACK_SLOW: 63,
  /** The RS ratio must sit above its own SMA of this period — outperforming AND trending. */
  RS_SMA_PERIOD: 20,
  /** Minimum relative return, in percentage points, at every rung. */
  MIN_REL_RETURN: 0,

  /** Setup — near breakout: within this % of the highest high of BREAKOUT_LOOKBACK bars. */
  BREAKOUT_PROXIMITY_PCT: 3.0,
  BREAKOUT_LOOKBACK: 50,
  /** Setup — reclaim: price closed back above its 50d SMA within this many bars, and holds. */
  RECLAIM_LOOKBACK: 10,
  /** Setup — coil: ATR(5)/ATR(20) below this counts as contracting volatility. */
  ATR_CONTRACTION_RATIO: 0.85,
  /** Setup — coil: high-to-low range of the last COIL_LOOKBACK bars, as % of price. */
  TIGHT_RANGE_PCT: 8.0,
  COIL_LOOKBACK: 10,

  /**
   * Expansion — minimum ratio of 5-day average volume to 50-day average volume.
   *
   * A LEVEL, not a slope. Gating on the slope of relative volume rejected 33 of 34 names on
   * the 2026-09-23 semiconductor board, including INTC on the session after it cleared its
   * base on 1.75x volume: the slope measures whether volume is still accelerating, which is
   * false on nearly every bar after the event. See `readExpansion`.
   */
  MIN_VOL_EXPANSION: 1.0,
  /** Expansion — bars used for the RS-line slope. */
  RS_SLOPE_BARS: 5,
  /**
   * Expansion — minimum RS-line slope, in % of the ratio level per bar.
   *
   * NOT the rotation tracker's `rsAccel`. That formula differences a 5-bar cumulative
   * relative gain against a 20-bar one and comes out NEGATIVE for steady outperformers and
   * POSITIVE for names stalling while their industry runs; see `readExpansion`.
   */
  MIN_RS_SLOPE: 0,

  /**
   * Risk — stop is the recent swing low; distance to it may not exceed this many ATRs.
   *
   * In ATRs rather than percent because the screen selects FOR volatility at MIN_ATR_PCT and
   * a flat percentage then means a different trade at each volatility: 8% is 1.3 ATR on a
   * 6%-ATR name (inside the noise) and 3.4 ATR on a 2.4%-ATR one.
   */
  MAX_RISK_ATR: 3.0,
  /** Risk — absolute ceiling on stop distance, so 3 ATR on a 10%-ATR name is still refused. */
  MAX_RISK_PCT: 12.0,
  /** Risk — below this ATR% a swing does not clear its own slippage (same bar as ENTRY_SCREEN). */
  MIN_ATR_PCT: 3.0,
  /** Risk — price this many ATRs above its 20d SMA is a chase, not an entry. */
  MAX_ATR_ABOVE_SMA20: 3.0,
  /** Swing-low detection: bars either side of the pivot. */
  SWING_PIVOT_BARS: 2,
  /** Swing-low detection window, in bars back from the last close. */
  SWING_LOOKBACK: 40,

  /** Bars of daily history required before a stock is screenable at all. */
  MIN_BARS: 70,
} as const;
