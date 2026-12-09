# EW-Scanner Project Instructions

## Overview
Next.js 16 market analysis platform on Vercel + Supabase. Multiple stock scanners (Elliott Wave, Confluence, Catalyst, Squeeze, PreRun), sector rotation (39 ETFs), pre-market trading bias, crypto rotation, automated nightly crons with Telegram alerts.

**Before every commit:** run `npx tsc --noEmit` **and `npm run build`**.

`tsc` is not sufficient on its own. It does no bundle analysis, and vitest stubs
`server-only`, so a client component importing a runtime value from a module that reaches
`server-only` transitively passes both and then fails the Turbopack build. That is exactly
how three production deploys errored on 2026-09-22: `turn-badge.tsx` imported
`rotationTurnBadge` from `rotation-turn.ts`, which reaches `prerun/data.ts` via
`calcRRG` -> `math.ts`. Only `npm run build` catches it.

## Architecture

### Universal Quality Gate
All cron scanners share a quality gate — `passesUniverseQualityGates()` in `src/lib/prerun/scoring.ts` holds the thresholds (price, market cap, dollar volume, data quality, ATR%).

**Non-scorer gate:** `loadAllScoredTickers()` in `persistence.ts` — skips tickers never seen in any scanner table during 14-day window. Safety: only activates when `scoredTickers.size > 50`. Applied in PreRun, PreRun 4h, Inflection, Transition, VCP.

**Sector rotation gate** (`applyQualityGates()` in `stock-enrichment.ts`): Stricter thresholds via `QUALITY_GATES` in `config.ts` — price >= $15, mcap >= $10B, dollarVol >= $200M, avgVol >= 1.0M, institutional >= 5%, plus SCAN_EXCLUSIONS filter and null mcap rejection.

**Rotation tracker gate** (`fetchStockPerformance()` in `rotation-tracker.ts`): Lightweight pre-filter before fetching 6mo charts: `price >= MIN_PRICE ($10)`, `dollarVol >= MIN_DOLLAR_VOLUME ($200M)`. Plus SCAN_EXCLUSIONS filtering when collecting stock symbols. Saves chart API calls for low-quality stocks.

Applied in 6 cron routes: PreRun preset/4h, Inflection, Transition, VCP, Institutional. NOT in single-ticker lookups or PreRunner.

### Scan Universe
- **Universe:** SP500 + NDX100 + ADDITIONAL_MEMBERS minus SCAN_EXCLUSIONS minus SCAN_SKIP (~464 tickers). Built via `buildScanUniverse()` in `src/data/index-tiers.ts`.
- **SCAN_EXCLUSIONS (145 tickers):** Structurally boring stocks (low ATR, secular decline, utility-like). Suppressed **everywhere** — scanners *and* the sector-rotation measurement path, so edits move sector breadth (see the Sector Rotation section). Review quarterly.
- **SCAN_SKIP (empty):** Scanner-universe-only exclusions. Read by `buildScanUniverse()` and nothing else — no breadth, enrichment, rotation tracker or sector bucketing. **Use this, not SCAN_EXCLUSIONS, to shrink the scan pool.** Safe because scanner scoring is per-ticker and absolute; removing ticker X cannot change ticker Y's score. The only cross-sectional couplings are the RS percentile in `topStocksToWatch` (needs >= 3 scored PreRun names per sector) and the Tier-2 breadth fallback (needs >= 5). Populate from evidence, not taste.
- **ADDITIONAL_MEMBERS (98 tickers):** Non-index stocks added for momentum/breakout relevance. Exempt from mcap gate — but price >= $10 and dollar volume >= $150M still apply, so sub-gate names sit dormant until they clear. Defined in `src/data/index-tiers.ts`. Last updated 2026-08-15. Review quarterly.
- **Share-class tickers:** Index lists use the dotted form (`BRK.B`, `BF.B`, `MOG.A`); Yahoo only accepts the dashed form. `toYahooSymbol()` in `yahoo-utils.ts` rewrites the outbound request and `fetchBatchQuotes` maps the response back, so internal/persisted symbols stay dotted. Any **new** Yahoo fetch site must call it — a dotted symbol returns an undefined price rather than an error, so it fails silently.
- **NDX100 updated:** Reflects June 22, 2026 rebalance + July 7, 2026 SPCX addition.
- **SP500 updated:** Reflects March 2026 (LITE, SATS) and June 2026 (MRVL, FLEX) additions.

### Preset Cron Details
- **Vercel limit:** 300s maxDuration, 240s time guard for Telegram
- **Batch settings:** BATCH_SIZE=15, BATCH_DELAY=500ms, PERSIST_INTERVAL=50
- **Params:** `?clear=true` (delete today's data), `?resume=true` (skip existing)
- **Telegram:** Always sends summary using full DB data (not in-memory partial)
- **Noise guards:** `finalScore > 0` required for persistence, Leading preset uses `finalScore` not `totalScore`

### Preset Qualification Criteria
| Preset | Key Criteria |
|--------|-------------|
| SNDK | pctFromAth >= 40, shortFloat >= 15, finalScore >= 18, scoreF >= 1 |
| Early Mover | pctFromAth >= 25, finalScore >= 14/16 (daily/4h), M2+L+F all >= 1 |
| Pullback | pctFromAth <= 40, finalScore >= 17/18, F >= 1 + L >= 1 |
| Leading | finalScore >= 18/20, M >= 1, J >= 1, F >= 1, quadrant LEADING/IMPROVING |
| Stealth | finalScore >= 14/15, M2 >= 1, OBV divergent or VP bullish |
| Early+ | **Deprecated** — merged into Stealth |

### Scanner Architecture

10 scanners unified via nightly confluence. **5 count for confluence:** Setup, Inflect, Trans, Inst, Rot. **5 badge-only:** QFE (derived from PreRun), Setup4h (same methodology), INF WATCH (low conviction), VCP (overlaps Setup), ICT (separate price-action methodology). **2 separate:** Catalyst (different timeframe), Squeeze (niche).

**Confluence scanners:**
| Scanner | Label | Detects | Key Files |
|---------|-------|---------|-----------|
| PreRun Setup | `Setup` | Breakouts from deep pullbacks (20%+ from ATH) | `scoring.ts`, `data.ts` |
| Inflection | `Inflect` | Accumulation cycle stage transitions | `inflection-scoring.ts` |
| Transition | `Trans` | Market structure transitions (ChoCH, BOS) | `transition-scoring.ts`, `market-structure.ts` |
| Institutional | `Inst` | Large-cap institutional runners ($20B+) | `institutional-scoring.ts` |
| PreRunner | `Rot` | Sector rotation leaders + turnarounds | `src/lib/prerunner/scoring.ts` |

### Scanner V3 — Leading Inputs + Runner Potential
Both accumulation-stage scanners were rebuilt to remove lagging inputs and add a magnitude dimension. **Intent unchanged:** Inflection still answers WHERE in the accumulation cycle; Transition still answers whether structure has flipped.

**Removed as lagging:** RSI position, EMA21/50 reclaim, higher-low counts, absolute RS levels, institutional ownership % (quarterly 13F, ~45d stale), the Liquidity multiplier (near-inert against a $150M-gated universe).

**Order-flow primitives** (`data.ts`, all from existing OHLCV, no new API calls):
| Field | Meaning | Replaces |
|---|---|---|
| `absorption` | share of down bars with >=1.2x volume and <=0.7x range (Wyckoff effort/result) | RSI in both SE components |
| `closeLocationMean` / `closeLocationFlat` | mean close position in range over 10 bars + flat-price flag | EMA reclaim |
| `pocketPivots` | up days whose volume beat every down day of the prior 10 | accumulation-day count |
| `structuralSpring` | undercut of a real swing low, reclaimed and held (2 = on volume) | `failedBreakdownRecovery`; works below the 50-day |
| `rangeAsymmetry` | mean up-bar range / mean down-bar range over 20 bars | up/down volume ratio |
| `rvolTrajectory` | 5-bar regression slope of relative volume — **existed already**, was QFE-only | nothing |
| `overheadSupply` | % of last year's volume transacted above current price, from the 5y weekly chart | nothing |

**Runner Potential** (`runner-potential.ts`, shared by both engines): overhead supply 30 · ATR% 25 · base energy 20 · float rotation 15 · insider buys 10. Answers *how far can this move*, which neither engine previously asked — two names with identical setup scores but 1.2% vs 4.5% ATR ranked the same. Deliberately **excluded from stage/state classification**: magnitude says nothing about cycle position. Required at >= 50 for `isStrongerSignal` in both engines.

**Component counts:** Inflection 6 → 5 (SE 25 / Demand 25 / Compression 15 / **Runner 25** / RS 10). Transition 8 → 6 (Structure 25 / SE 15 / Demand 20 / Compression 10 / **Runner 20** / RS 10).

**Regime gate** (`regime-gate.ts`): `buildRegimeGate()` maps the macro regime onto a threshold penalty (RISK_OFF +10, INFLATIONARY/MIXED +5, scaled by confidence) applied to `isPrimarySignal`, `isStrongerSignal` and TRIGGERED. **Not a scoring component** — it raises the bar for the alert tiers without changing scores, so backtests compare like with like across regimes. Both crons fetch it once via `fetchMacroRegime()` and report it in the response.

**Shared aggregator:** `score-slot.ts` holds `ScoreSlot` + `nullNeutralScore()`, used by both scorers and Runner Potential.

### Shared Feature Semantics
Fields in `PreRunStockData` that scorers must read carefully:
- **`obvDivergent`** — OBV within 15% of its 20-bar **range** high while price is >10% below its 20-bar high. Normalized by range, not by the cumulative OBV level (that level depends on where the chart series starts and is not comparable across tickers).
- **`rsi14`** — true Wilder RSI(14) on daily; rescaled period on intraday only.
- **`higherLowsCount`** — range is **0-2**, not 0-3 (three swing lows give two pairwise comparisons). A `>= 3` branch is unreachable. `scoreL` in `scoring.ts` still has one, so PreRun criterion L currently caps at 1 — left as-is because widening the window shifts calibrated PreRun/QFE/Institutional thresholds.
- **`recentSwingLow`** — most recent confirmed swing low; the preferred structural stop.
- **null vs false/0** — `failedBreakdownRecovery` is null when price is below the SMA50, and `vpDivergenceBullish` is null when no recent lower low exists. Null means *the pattern does not apply*, and null-neutral scorers exclude the slot; `false`/`0` means real negative evidence. Consumers using `=== true` or `?? 0` are unaffected.

**Known unfixed:** `calcVolumeAccumulation`/`calcMoneyFlowPersistence` define an up day as `close > open` while `calcOBV`/`calcAccumulationDays`/`calcDistributionDays` use `close > prevClose`. `atrRatio5v20` compares the last 5 bars against a 20-bar window that contains them, biasing the ratio toward 1. Both feed calibrated thresholds in PreRun criterion N and Institutional, so changing them shifts other scanners.

**Scanner overlap:** Setup is the core engine (QFE 100% derived from it). VCP partially overlaps Setup criteria N+L. Institutional partially overlaps Setup F+M+J but targets mega-caps ($20B+). Inflection answers WHERE in cycle (stage) vs HOW STRONG (score) — different question from Setup. Transition complements Inflection (structural pivots vs statistical components). Rot is unique (ties stocks to macro rotation). Catalyst has unique timeframe. Squeeze has no overlap (SI%, FTD, float).

### Transition Scanner
**11-state model** (ordered bearish to bullish):

| # | State | Description |
|---|-------|-------------|
| 0 | MARKDOWN | Active downtrend, lower highs + lower lows |
| 1 | SELLING_EXHAUSTION | Down-volume declining, RSI recovering |
| 2 | ACCUMULATION | Range-bound, OBV divergence, volume drying up |
| 3 | DEMAND_INCREASING | Up-volume expanding, higher lows forming |
| 4 | BULLISH_CHOCH | Close above most recent swing high (change of character) |
| 5 | HIGHER_LOW_FORMATION | Higher low confirmed after ChoCH |
| 6 | BULLISH_BOS | Close above preceding swing high (break of structure) |
| 7 | COMPRESSION | Range tightening before expansion |
| 8 | EARLY_EXPANSION | Breakout with volume confirmation |
| 9 | SUSTAINED_MARKUP | Trending higher with healthy pullbacks |
| 10 | EXTENDED | Overextended — caution |

**5 alert states:** WATCH (states 1-3), ARMED (state 4+ with trigger level), READY (within 2 ATR of trigger, **or** a cleared trigger whose break lacked participation), TRIGGERED (cleared trigger + confirmed break + not extended), INVALIDATED (price below invalidation level, or MARKDOWN).

**Trigger level** (`computeTriggerLevel`): the nearest *unbroken* swing high above current price within a 40-bar lookback; if price has cleared every recent pivot, the highest of those cleared pivots. It must be a level price still has to clear — using the most recent swing high made the trigger self-satisfying, since ChoCH is *defined* as a close above that pivot, so every ChoCH read as TRIGGERED.

**Break confirmation** (`evaluateBreakConfirmation`): the break bar must show volume >= 1.3x the 50d average **or** close in the top 40% of its range. Unconfirmed breaks stop at READY.

**Failed breaks:** `ChoCHResult.holding` / `BOSResult.holding` report whether the latest close is still above the broken level. A failed break scores 12/40 instead of 40 in ChoCH 3a / BOS 4a rather than counting the same as a live one.

**Extension guard:** `checkExtensionRisk` (pctFromAth < 5 **or** distEma > 3 ATR) blocks TRIGGERED and `isPrimarySignal`, and is persisted as `extension_risk`. Note this is deliberately broader than the EXTENDED *state* (which requires both) — a risk flag should be conservative, a state should be specific.

**6 scoring components** (V3, weighted to 100): Structure 25%, Supply Exhaustion 15%, Demand Emergence 20%, Compression 10%, **Runner Potential 20%**, RS Trajectory 10%. Uses N-bar pivots (default 3-bar) for swing detection.

**Pre-structure scoring:** when no ChoCH/BOS has printed, the Structure slots are `hasData: false` and its 25% is redistributed proportionally across the remaining components. Previously a stock at the moment of maximum opportunity — supply done, demand emerging, structure about to flip — was charged a zero across 25% of the composite for an event that had not happened yet, and could never rank highly. A **detected-but-failed** break is still scored (ChoCH 12/40, BOS 10/35) because that is real negative evidence. Score answers *how good is the evidence*; state answers *where in the cycle* — a coiled pre-breakout name can score 75 while sitting in ACCUMULATION.

**Cron:** Fetches 3mo daily chart for OHLC. Skips MARKDOWN state, gate failures, and scores < 25. Supports `?clear=true`. Series under 30 bars are scored with `structure_available = false` and excluded from confluence.

**UI:** Top Picks banner (top 10 TRIGGERED+READY), state distribution bar (clickable filter pills), INF cross-reference badge on overlapping tickers.

### ICT Pre-Expansion Scanner
Badge-only scanner (`Setup`-independent) at `/prerun/ict-daily`, cron `/api/ict/cron/daily` 02:35 UTC Tue-Sat. Pure OHLC state machine — no MA, RSI, OBV, ATR or volume anywhere in it. Files: `src/lib/ict/{engine,scoring,multi-tf,cisd,data,aggregate,config,types}.ts`.

**Bullish only.** There is no bearish mirror — no buy-side raid, bearish MSS or sell-side draw. In a downtrend it keeps emitting long setups and says nothing about the other side. Stated on the page header, the guide and `config.ts`.

**11-state ladder** (strictly ordered; one candle may satisfy several rungs):
SSL raid -> structure high -> displacement -> MSS -> FVG -> retrace -> higher low -> BSL built -> armed -> trigger (CISD) -> ignition.

| Construct | Rule |
|---|---|
| SSL raid | Sweep + reclaim of a level holding >= `SSL.MIN_CLUSTER_COUNT` (2) roughly equal lows. A pool, not a rolling 10-bar minimum |
| FVG | 3-candle gap whose **middle candle** clears `FVG.MIN_LEG_BODY_RATIO` — an imbalance matters because displacement left it |
| Higher low | Pivot-confirmed low above the protected low, reclaimed next bar. **Trails the protected low** to that level |
| BSL | Nearest **unbroken** pivot-high cluster **above price** in a 40-bar window; falls back to the highest cleared pivot with `unbroken: false` |
| CISD | Close above the open of the **first candle of the contiguous bearish run**, not the last lone down bar |

**Invalidation** is two-sided: a close at/below the protected low, **and** a close below the FVG floor (an inverted gap is resistance). On a break the engine resets and keeps hunting — it always reports the **live** state and carries the earlier break as `prior_invalidation_*`. It never returns a dead high-water setup.

**Stale expiry** (`BAR_BUDGETS[tf].staleExpiry`) is separate from invalidation and load-bearing. FVG_CONFIRMED, BSL_BUILT and IGNITION are **absorbing**: each waits on something that may never come, and none invalidates when price walks *away*, because the protected low sits far below. A setup that has not progressed within the budget is abandoned so the engine hunts a fresh raid. Without it the first production run reported median ages of 297 bars at BSL and 577 at Ignition — names carrying a BSL target 85% below spot from 2000+ bars back — and those distances overflowed `distance_to_bsl_pct`, taking whole upsert batches with them (422 qualifying, 369 persisted). An expiry is **not** recorded as a `prior_invalidation_*`: nothing broke, so flagging it as a break would misreport the risk.

**Dealing range** = raid low to the running high. Drives premium/discount and the OTE band (0.62-0.79). This is a different scale from FVG retracement depth: a setup can be mid-gap and still in premium.

**Entry quality reads `entryRetracement`, not current position.** ICT has two entry models — the retracement into a PD array, and the expansion through liquidity — and the ladder covers both. ARMED *requires* price within 3% of the draw, so it is in premium **by construction**; grading it on where price sits now scored every state the page exists to surface at close to zero, and flagged all of them `is_late_entry`, leaving Top Picks permanently empty. `entryRetracement` is the deepest discount reached since the MSS — "did this setup ever offer an entry" — which measures the same idea without contradicting the ladder. For the same reason `detectLateEntry` applies the FVG-distance test only below BSL_BUILT, and premium is surfaced as its own badge rather than a disqualification.

**Transition lookups must be scoped to the current setup.** `transitions` is an audit trail and deliberately survives a reset, so a plain `.find()` returns the first match ever recorded — possibly from a setup that died hundreds of bars ago. `currentTransition()` searches backwards and requires `barIndex >= sslBarIndex`.

**Score (100 pts, 10 components):** State 12 · Displacement 14 · Entry (P/D + OTE) 14 · FVG 10 · BSL 10 · Compression 10 · Retrace depth 8 · Coherence 8 · Invalidation 8 · Recency 6. State is deliberately a minority — every other component is already gated on reaching a state, so a tall state weight charges twice and collapses `score` into `state_order`. Invalidation distance is a **band** (1.5-5% ideal), not a ramp: precision is the edge. Coherence and recency budgets are **per-timeframe** (`BAR_BUDGETS`).

**Timeframes: 1h, 4h, 1d, 1wk** in two families — intraday (1h/4h, one shared chart) and swing (1d/1wk). Confluence blends the best member of **each family once** plus a bonus per additional armed family, so one chart cannot be counted three times. 8h/12h were removed: a 6.5h RTH session cannot form either candle.

**Aggregation:** `aggregateSessions()` in `aggregate.ts`, **not** the shared `aggregate4hOHLC`. That helper groups by index from the series start (buckets straddle days) and drops the trailing partial group. Both are fine for the calibrated PreRun 4h scanner it serves and neither is acceptable here, so this is a separate function rather than a change to that one.

**HTF bias** (`computeHTFBias`): ALIGNED (a swing TF past MSS, **or** reading structurally bullish) / COUNTER (both swing TFs structurally bearish) / NEUTRAL otherwise. Applied as a **gate on `is_tradeable` and the nightly badge, never as a score adjustment** — same treatment the regime gate gets in Inflection/Transition, so scores stay comparable across regimes.

⚠️ **The ladder cannot supply this on its own.** A ladder state of NONE means *no setup has started*, not *this chart is bearish* — a stock in a clean uptrend that never swept a pool of equal lows never enters the ladder at all. Reading NONE as bearish labelled 55% of the production board COUNTER, JPM/ICE/CMG/DOW among them. `readStructuralBias()` in `engine.ts` reads the chart directly instead: last two confirmed pivot highs and lows, higher-lows-plus-higher-highs is bullish, the mirror is bearish, anything else neutral. Still indicator-free.

**Cron:** one `fetchBatchQuotes(universe)` up front supplies `company_name` and a sub-$10 price pre-gate (saves 3 chart calls per rejected name). Persists state order >= 3 and score >= 15. 14-day retention, `?clear=true`.

**Not in confluence.** ICT is one of the badge-only scanners (`NON_CONFLUENCE` in the nightly summary) — it is a separate methodology, not a fifth confirming vote.

**`src/lib/ict/scored/`** is a second, complete implementation imported by nothing. It grades each ingredient independently rather than laddering. Left in place; it is dead code and will drift.

### Sector Rotation System
Scores 39 ETFs across 4 categories via Yahoo Finance chart API.

**⚠️ Sector stock lists are load-bearing for scoring.** `sector-rotation.ts` computes **breadth** — 15% of the composite (`COMPOSITE.BASE_WEIGHTS.breadth`) — as the % of a sector's `stocks` trading above their 50d SMA. Names that fail `QUALITY_GATES` still vote; those gates apply in enrichment, not breadth. **SCAN_EXCLUSIONS members do not vote**, and the path is indirect: `sector-rotation.ts:134-136` filters the set out of the batch-quote fetch, and Tier-1 breadth resolves each listed member through those same batch quotes (`:244-247`), so an excluded symbol has no quote and drops out of `quotesInSector`. 100 of the 567 sector symbols are currently excluded this way. **Adding a name to SCAN_EXCLUSIONS therefore shifts breadth** — use SCAN_SKIP instead when the intent is only to stop scanning. Consequences when editing a `stocks` array:
- Breadth is a *percentage*, so list size doesn't dilute it — but **composition shifts it**. Cutting weak names inflates breadth and the composite (survivorship bias); cutting strong names deflates it.
- Tier 1 breadth needs **>= `SCORING_SIGNALS.BREADTH_MIN_CONSTITUENTS` (5) stocks with a resolvable quote + SMA50**. Below that it falls back to PreRun data (Tier 2). If Tier 2 also falls short, a basket that **lists stocks** reports `breadthPct: null` and `computeComposite()` reweights the remaining 5 components (dataQuality drops to 85). The ETF sigmoid proxy (Tier 3) is reserved for genuinely **stock-less** baskets — cross-asset ETFs and the money-flow theme ETFs — because it is derived from the ETF's own price vs SMA20 and would otherwise restate momentum (25% of composite) as breadth (15%).
- Removing a symbol from its **canonical** sector also changes `getSectorForSymbol()`, which buckets the PreRun universe — the ticker falls to "Other".

**Canonical sector is pinned, not positional.** `PRIMARY_SECTOR` in `sector-universe.ts` maps every symbol listed in 2+ baskets to its canonical sector id. `_symbolToSector` honors pins first and falls back to first-wins only for uncontested symbols. This drives the `sector` column on every scanner row, the PreRun/STRAT universe buckets, and the Tier-2 breadth pool. **Any new symbol added to a second basket must be pinned** — `findUnpinnedContested()` returns unpinned overlaps and `sector-universe.test.ts` fails the build if the list is non-empty. 104 symbols currently pinned — one per contested symbol, exactly.

**Multi-listed symbols emit one enrichment row per basket.** 104 of the 567 sector symbols sit in 2+ baskets (86 in two, 15 in three, 3 in four), and the `stockInputs` loop in `sector-rotation.ts` iterates listed members, not canonical owners — so ORCL is enriched three times (IGV / XLK / AIQ), each row carrying that basket's quadrant, composite, acceleration and stealth. That is deliberate: 5 of the 6.5 `scoreConviction()` weights plus the P4 penalty are basket-dependent, so ORCL-as-software and ORCL-as-AI are genuinely different reads, and `/sectors/picks` groups by `sectorEtf` to show them side by side. **Breadth is unaffected** — it is a per-basket percentage, so overlap is not double-counting.

The hazard is symbol-keyed consumers. `enrichStocks()` sorts HIGH → MEDIUM → WATCH before returning, so a bare `map.set()` loop over `passed` kept the *weakest* read of a multi-listed symbol. `EnrichedStock.isCanonicalSector` (set from `getSectorForSymbol()`) marks the one row matching the `PRIMARY_SECTOR` pin; `buildEnrichedMap()`, the daily-briefing top-5, `/rotation` and the two daily pages filter on it. **Absent/undefined means canonical** — crypto dedupes upstream via `seenTokens`, and pre-flag snapshots must not filter to empty. Do **not** apply the filter in the producer loop: `artificial-intelligence` owns 7 of its 57 listed names and `space-defense-innovation` owns 0, so canonical-only enrichment would empty the sub-sector picks. Guarded by `canonical-row.test.ts`.

**Thin baskets:** UFO carries 3 members after the 2026-08-08 micro-cap trim and the 2026-09-22 delisted-ticker trim, so it reports null breadth by design; reaching the minimum would mean re-adding the trimmed names. ARKX (7) clears it. **KRE lists 6 and resolves 4**, because 2 of the six regional banks are in SCAN_EXCLUSIONS and therefore never get a batch quote — the `breadth viability` test in `sector-universe.test.ts` counts *listed* members, so it reports only UFO as thin, and the Tier-1 minimum is checked against *resolvable* ones. Sub-sector baskets mostly do not own their members canonically (ARKX owns 0, AIQ owns 6 of 56) — that is fine for Tier 1, which counts listed members regardless of ownership, but it empties their Tier-2 pool.
- To trim safely, remove above-SMA and below-SMA names in the sector's current breadth ratio and re-verify breadth is unchanged. Last trim 2026-08-15: 88 symbols removed across GICS sectors, verified 0 breadth drift in all 22 sectors. Sub-sector baskets (AIQ, ITA, ARKX...) are hand-curated and excluded from mechanical trimming.
- **Delisted-ticker trim 2026-09-22:** 27 symbols removed (30 listings, plus 3 now-orphaned `PRIMARY_SECTOR` pins) after `scripts/audit-sector-assignments.mjs` found they return nothing from either Yahoo endpoint the app uses. Breadth-neutral **by construction** rather than by careful selection — a symbol with no quote already drops out of `quotesInSector`, so it was contributing to neither numerator nor denominator. Verified anyway: `resolvable` counts and breadth percentages identical across all 22 baskets, no Tier-1 eligibility changes. The ratio-matched procedure above is for trimming **live** names, where composition genuinely does move breadth; it does not apply here.
- **GICS realignment 2026-09-25:** seven names moved to the basket GICS actually files them in, after auditing every symbol against the S&P 500 GICS table rather than against Yahoo (Yahoo/Morningstar disagrees with GICS on whole industries, so it flags ~5 false positives per run). `AAPL` (Technology Hardware) and `CSCO` (Communications Equipment) left IGV — the top-down screen had been grading Apple's RS against a software index at rungs 2 and 3; `CDNS`/`SNPS` moved SMH → IGV (EDA is Application Software under GICS, and both are top-25 holdings of the real IGV); `TDY` moved XLI → XLK (Electronic Equipment & Instruments); `TGT` gained an XLP listing and pin (Consumer Staples Merchandise Retail since the 2023 restructure), `ALLE`/`MAS` an XLI listing and pin (Building Products). **The rule applied: list a name in every basket whose real ETF holds it, and pin it to its GICS root.** XHB and XRT are *Select Industry* ETFs whose constituents cross GICS sectors, so their members keep the XHB/XRT listing — `DG`, `DLTR` and `BLDR` were already handled this way and are the precedent. That is why 6 non-canonical listings remain and are correct. **Breadth deltas, measured before and after with `scripts/verify-breadth.mjs`:** SMH 66% → 64%, IGV 67% → 69%, XLI 14% → 15%, XLK 65% → 63%, XLP and XHB and XRT unchanged. No basket changed Tier, none crossed the 60% `ENTRY_SCREEN` gate. `TGT`/`ALLE`/`MAS` are in SCAN_EXCLUSIONS, so those three moves are breadth-inert by construction — only the `sector` column changes. Guarded by the `files each name under the GICS sector it is actually in` test.
- **`scripts/verify-breadth.mjs`** prints listed / excluded / unquoted / resolvable / above / breadth per stock-bearing basket, exactly as Tier 1 computes it. Run it before and after any `stocks` edit and diff the two — that is the ratio-matched verification the section above asks for, made mechanical.
- **Sector membership drifts as names delist.** 26 of those 27 were basket-only — `index-tiers.ts` gets maintained when the index changes and `sector-universe.ts` does not, so dead names accumulate here and nowhere else. `node scripts/audit-sector-assignments.mjs` re-checks every symbol against Yahoo's reported sector and flags the unresolvable ones; `--parse-only` runs its self-checks offline in a second. It runs **two passes**: the canonical basket (which drives the `sector` column) and then every other listing — breadth is per basket, so a name misfiled in a non-canonical basket still votes there, and a canonical-only check is blind to it. `EXPECTED_SYMBOL` carries the seven names where GICS and Yahoo genuinely disagree and GICS is what we follow (`BR` `FTV` `LDOS` `UBER` `GRMN`) or where the basket is thematic (`NBIS` `ONDS`); it is keyed on the Yahoo sector so a reclassification re-opens the question. The board reads 0 MISMATCH as of 2026-09-25 — a flag on the next run is new information.

**ETF Universe (39 total):**
| Category | Count | Examples |
|----------|-------|---------|
| GICS Sectors | 14 | XLK, XLF, XLE, XLV, XLI, XLY, XLP, XLU, XLB, XLRE, XLC, SMH, IGV, XBI |
| Sub-Sectors | 16 | KRE, XHB, XRT, IYT, ITA, ARKX, UFO, AIQ, DRAM, EUV, CIBR, WGMI, DTCR, BOTZ, NLR, QTUM |
| Cross-Asset | 5 | GLD, TLT, HYG, EEM, UUP |
| Leadership Baskets | 4 | MAGS, QQQ, IWM, ARKK |

**Money-flow theme ETFs (added 2026-08-15):** DRAM, EUV, CIBR, WGMI, DTCR, BOTZ, NLR, QTUM are **ETF-only** (`stocks: []`) — scored for RS/RRG/composite/acceleration but excluded from sector picks and rotation × scanner confluence via `getSectorsWithStocks()`. BOTZ overlaps AIQ and EUV overlaps SMH/DRAM by design.

**Pipeline:** Fetch 1y OHLCV → RS vs SPY → RRG quadrant → composite (0-100) → acceleration/momentum/stealth → regime alignment. Acceleration: fixed-range normalization ([-10, 10]). Momentum weights: 63d=0.35, 126d=0.25, 189d=0.25, 252d=0.15.

**Rotation Turn** (`rotation-turn.ts`, `ROTATION_TURN` in config): a **dated** RS inflection reported beside `quadrant`, never folded into it. `calcRRG` stacks a 10-period EMA → 200-bar z-score → 10-period ROC → second z-score, so RS-Momentum cannot cross 100 until a turn is weeks old. SMH 2026-09: RS line bottomed 09-14, reclaimed its 20d SMA 09-17, its 50d 09-18 — the quadrant printed LEADING on 09-21, after most member names had moved.

Stages `NONE → TURN_FORMING → TURN_DETECTED → TURN_CONFIRMED → QUADRANT_CONFIRMED` (`TURN_STAGE_ORDER` for comparisons), plus `rsLowDate` / `formingDate` / `turnDate` / `confirmedDate` / `quadrantDate` and `quadrantLagBars`.

**`TURN_FORMING` is the watchlist stage and the only one that fires before a reclaim** — RS line still *below* its fast SMA, but risen two sessions with the gap narrowing each time. SMH: forming 09-16, reclaim 09-17, slow-SMA confirm 09-18, quadrant 09-21. Entry-to-09-21 relative returns were +6.67% / +4.89% / +2.47% / 0.00% respectively, so the session matters. **It is not a position signal and the copy must never imply one:** 1,895 fires over 37 ETFs × 3y (12.7/week board-wide), under half followed by a reclaim within 5 sessions, forward returns +0.02%/3d, −0.04%/5d, −0.14%/10d, −0.04%/20d against a control of +0.03/+0.04/+0.08/+0.19. `turnDate`, `confirmedDate` and `quadrantLagBars` are all null at this stage by design — a forming setup must not be readable as a completed one. `FORMING_RISING_SESSIONS: 2`; raising it to 3 cuts volume to 4.0/week but stops firing on 09-16 at all. Only the UP direction forms — the mirror would fire on any two-day dip inside an uptrend and would clobber the turn dates of every sector in one.

**REJECTED: breadth velocity as a filter on `TURN_FORMING`** — do not re-propose without new evidence. Measured on 446 forming events across the 21 baskets with >= 5 members (2024-11-19 → 2026-07-21, breadth computed as ENTRY_SCREEN computes it): correlation between 3-session breadth velocity and forward 10d relative return is **0.016**. Top velocity quartile lifts reclaim-within-5 from 43% to 54% but its forward returns are indistinguishable from control; `vel3 >= +15pp` is *worse* than `>= +10pp` on every horizon (a threshold reversing as it tightens is noise); and the exact SMH-09-16 shape — velocity >= +10pp with level < 45% — is historically a **loser** (n=21, −0.99%/20d, 33% positive). Unexpected same-run result worth a real study but **not** a change: breadth *level* at the forming date looks **inverted** — bottom quartile +0.65%/20d at 58% positive vs top quartile −0.60% at 37%, and events clearing the 60% gate ran −0.61% at 37%. Measured at a different bar than ENTRY_SCREEN's rotation start, so not a contradiction of that study; one slice among ~20 examined, so a hypothesis. Carried on `SectorRotationScore.rotationTurn` and `RotationTrackerResult.rotationTurns` (keyed by sector id — an event is a closed period, the turn is a live read). Surfaced on `/sectors` cards, the expanded-card timeline, `/rotation` cards and the `/sectors/picks` entry-signals panel, and **alerted** as the RS Turns block heading the 03:02 UTC rotation × scanner confluence message — see `src/app/api/CLAUDE.md`.

⚠️ **A faster quadrant was measured and rejected — do not re-propose without new evidence.** 37 ETFs, 3y of point-in-time quadrants (~27k sessions), eleven candidate triggers: median lead over the shipped quadrant was **0-1 sessions**, signals went 751 → 1,008-1,823, 5-session reverts 17% → 34-61%, median run 14d → 4d. Forward 20d return vs SPY after promotion: control 47.7% positive / +0.19%, shipped quadrant 45.6% / −0.05%, every fast rule 45-47% / ~0% — **promotion carries no standalone edge at either speed**, matching `scripts/rotation-backtest/README.md` ("the gate alone is worthless… the veto does most of the work"). So the turn is a dated read, not a score or a gate.

Two things the module is deliberately honest about: `rsLowDate` is **retrospective** (on 09-14 SMH underperformed SPY by 4.31% with its RS line 2.83% under the 20d — no live rule fired there), and `priorFailedAttempts` reports the cost of the speed (SMH reclaimed its 20d five times in seven weeks; 08-07, 08-12, 08-27 and 09-04 all failed). `rsLowDate` is the **excursion** low the reclaim came off; `legLowDate` is the wider lookback low — SMH prints 09-14 and 07-29. `quadrantLagBars` is never negative: a quadrant already in the bucket sets `quadrantAlreadyAligned` instead.

**`ROTATION.QUADRANT_GUARD_RESPECTS_TURN`** (true) lifts the 5-day RS-golden-cross suppression when the turn is UP and confirmed. The guard's premise — RS strength contradicting the quadrant is noise — inverts during a rotation start, and on the 2026-09-21 board it was suppressing XBI, XLV and XLE. Safe because the guard only touches the last `QUADRANT_GUARD_DAYS` bars: a suppressed bar is unsuppressed once it ages out and `detectRotationEvents` dates the event from that same bar, so **start dates and the bar ENTRY_SCREEN measures on are unchanged** — only live recognition moves, by up to 5 sessions.

**Measured and rejected: moving `startDate` onto the turn, or letting the turn drive the timing tiers.** `scripts/rotation-backtest/5-turn-vs-start.mjs`, 64 paired rotations, median lead 5 sessions. The ETF captures more from the turn bar (+6.59% vs +4.71% forward 20d) and the member stocks capture **less** (68% win / +12.04% vs 77% / +13.39%), because at the turn bar the members have not confirmed: gate passes 7/64 vs 22/64, mean breadth 49.7% against a 60% gate, 1.5 qualifying names vs 2.2. The turn is early for the sector and too early for its members — a notification device, not an entry device. Showing a young rotation earlier is supported; entering earlier is not, which is exactly the split the picks panel implements.

**Centralized Config:** All thresholds in `src/lib/sector-rotation/config.ts`. Sections: REGIME, COMPOSITE, ROTATION_TURN, ROTATION, QUALITY_GATES, CONVICTION, LEADERSHIP, RISK_FLAGS, POSTURE, SMART_MONEY, TOP_STOCK_WEIGHTS, CLASSIFICATION, SCORING_SIGNALS, ROTATION_LIFECYCLE, ROTATION_CONVICTION, SUB_SECTOR, CRYPTO_QUALITY_GATES, EXTENSION_TIERS, PRERUNNER, CRYPTO_WEIGHTS, PREMARKET_SCORING. **Never hardcode thresholds** — always add to config.ts and import.

### Pre-Market Trading Bias Engine
Inputs: ES=F, NQ=F, YM=F, RTY=F, VIX, sector breadth.

**Classification (`classifyBias`):** magnitude gate (< 0.08% → Neutral) → unanimous check → magnitude-weighted majority (1.5x ratio) → count-based override (3+ agree) → even-split tiebreaker (±0.15%) → fallback to checklist score.

**`sign()` threshold:** Futures with |changePct| < 0.1% = "flat". **Alignment reasons:** `buildReasons()` annotates which futures are below threshold, e.g., "2 of 4 equity futures aligned bullish (ES below threshold)".

**Asset-to-avoid (`pickBestWorst`):** Median-deviation — futures contract deviating most from group median flagged as avoid (min 0.15pp deviation). **Conflict guard:** if `assetToAvoid` matches `bestToTrade.symbol`, `assetToAvoid` is cleared.

**Best-to-trade:** When bias is Neutral/Flat, no trade recommended (`bestToTrade: null`). When bullish, picks futures with highest changePct for long. When bearish, picks most negative for short.

**Outputs:** `TradingBias` object with bias, confidence (0-100), preferredDirection (Long/Short/Flat), leading/weakest asset, bestToTrade/assetToAvoid, dayType, VIX interpretation, playbook text, reasons array.

**9 AM Snapshot** (`/sectors/brief`): Shows persisted prediction + live bias (2-min refresh). Divergence badges: Reversed (red), Faded (amber), Shifted (amber), Adjusted (gray). Snapshot futures filtered to equity only (ES/NQ/YM/RTY).

**Backtesting:** Daily briefing cron backfills previous day's open-to-close returns, evaluates `bias_correct`, purges > 90 days.

### Crypto Rotation
Mirrors equity sector rotation for crypto. Adapted quality gates from `CRYPTO_QUALITY_GATES` in config (lower thresholds, `MAX_EXTENSION_PCT: 200`). Reuses equity classification/conviction. Null mcap rejection aligned with equity.

**Canonical basket is pinned**, same as equity. `CRYPTO_PRIMARY_SECTOR` in `crypto-sector-universe.ts` maps each of the 9 tokens listed in 2+ of the 10 baskets to its canonical id; `findUnpinnedContestedCrypto()` plus `crypto-sector-universe.test.ts` fail the build on an unpinned overlap. Tie-break, in order: **(1) a basket's proxy token — its `etf` — is pinned to that basket**, since benchmarking a basket against a token scored elsewhere is incoherent; (2) otherwise the narrative that drives the price. Unlike equity, crypto emits **one row per token** — `crypto-rotation.ts` skips non-canonical baskets outright, so `isCanonicalSector` is always true there and there is no per-basket picks view to preserve.

## Patterns & Conventions

### Centralized Config Pattern
All sector rotation thresholds in `src/lib/sector-rotation/config.ts`. **Never hardcode thresholds** — add to config.ts and import.

### Stock Enrichment
**Phase classification** (`classifyPhase()` in `stock-enrichment.ts`):
- P2_TURNAROUND: pctFrom50ma in [-5%, 3%] AND rsAccel > 0.5 AND volRatio >= 1.2 (checked first — most specific)
- P1_BASING: below 50MA AND rsAccel > 0
- P3_TRENDING: above 50MA AND pctFrom50ma > 3% AND rsAccel >= 0 AND volRatio >= 0.7
- P4_EXHAUSTING: above 50MA AND rsAccel < -2.0 AND sectorAccel < -3 (dual gate required — single negative metric doesn't trigger)

**Fallback (above 50MA):** rsAccel AND sectorAccel both deeply negative → P4, rsAccel >= 0 + volRatio >= 0.7 → P3, else → P2 (not P1 — can't be "basing" above 50MA). **Fallback (below 50MA):** always P1_BASING.

The `rsAccel` metric (`pctFrom50 - pctFrom200`) is naturally deeply negative for healthy uptrends, so P4 requires BOTH metrics deeply negative.

**Conviction** (`scoreConviction()`): 6 weighted signals plus phase penalty.

| Signal | Weight | Condition | Type |
|--------|--------|-----------|------|
| sectorQuadrant | 1.5 | IMPROVING or LEADING | Structural |
| sectorComposite | 1.5 | >= 70 | Structural |
| stockCategory | 1.0 | TURNAROUND or LEADER | Structural |
| rsAccel | 1.0 | >= 3.0 | Tactical |
| sectorStealth | 1.0 | stealth + (volRatio >= 0.8 or TURNAROUND/LEADER) | Structural |
| volumeRatio | 0.5 | >= 1.2 | Tactical |

P4 penalty: -1.5. Tiers: HIGH >= 4.0, MEDIUM >= 2.5, WATCH < 2.5.

**Category:** LEADER (above 50MA + outperforms sector + vol >= 1.0x), CATCH_UP (above 50MA fallback), TURNAROUND (below 50MA + rsAccel > 0.5 + vol >= 1.0x, or rsAccel > 1.0 alone), AVOID (below 50MA, no turnaround signal).

**Null-data tracking:** `marketCap` null rejected when `REJECT_NULL_MARKET_CAP: true`. When `institutionalPct` or `ret20d` are null, corresponding gates are bypassed (don't reject on missing data) but tracked via `dataWarnings: string[]` on `EnrichedStock`.

### Cross-Page Phase Classification
Three pages classify phases using different above-50MA metrics (intentional design tradeoff):
- `/sectors` dashboard: `sectorRS` (stock vs sector ETF), single-metric gate
- `/sectors/picks` enrichment: `rsAccel` with dual gate (rsAccel AND sectorAccel both deeply negative)
- `/rotation` tracker: `rsAcceleration` (stock vs sector ETF, 5d vs 20d)

Dashboard card conviction (0-11 additive) differs from enrichment conviction (6 weighted signals) — intentionally different systems for different contexts.

**Known differences (by design):**
- `sectorRS = -3` but `sectorAccel > -3` → "exhausting" on dashboard but NOT P4 in enrichment (dual gate fails). Dashboard is quick-glance; enrichment is rigorous.
- Dashboard conviction (0-11 additive) vs enrichment conviction (6 weighted signals) — intentionally different systems.
- Both `sectorRS` and `rs20d` null → dashboard defaults to "neutral" (correct for insufficient data).
- Below-50MA: `rsAccel` used consistently across all pages — meaningful in this context.

### Persistence Functions (per table)
5 standard functions: `upsert*()`, `purgeOld*()`, `load*()`, `load*Dates()`, `load*Multi()`.

### Cron Route Pattern
CRON_SECRET auth via Bearer token, batched scanning with time guard, incremental persist, purge old data, full DB read for final counts. Individual crons do NOT send Telegram — consolidated via nightly summary.

### Daily Page Pattern
Client component, date tabs, sortable table, filters, streak badges, score delta, dropped section, sector pills, CSV export, copy watchlist. Use `fmtNum` from `@/lib/daily-format`, wrap tables in `TableErrorBoundary`.

### Audit Standard
When asked for audit, check: (1) functional correctness, (2) code quality/resilience, (3) content flow, (4) user flow, (5) task flow, (6) screen flow, (7) navigation flow, (8) state flow, (9) UX consistency, (10) data accuracy, (11) edge cases.

### Regime Sector Alignment
`isRegimeAligned()` in `rotation-helpers.ts` maps sector display names to GICS parent via `REGIME_SECTOR_DISPLAY_MAP`. Regime's `favoredSectors`/`avoidSectors` use GICS parent names.

**Sub-sector mappings:**

| GICS Parent | Mapped Sub-Sectors |
|---|---|
| Technology | Semiconductors, Software & Cloud, AI & Robotics, Memory, Lithography & Photonics, Cybersecurity, Robotics, Quantum |
| Health Care | Biotech |
| Consumer Discretionary | Homebuilders, Retail |
| Financials | Regional Banks, HPC & Bitcoin Miners |
| Industrials | Transports, Aerospace & Defense, Space & Defense Innovation |
| Energy | Nuclear |
| Real Estate | Data Centers |

**Intentionally unmapped:** Cross-asset and leadership baskets return "neutral" — regime opinions are equity-sector focused.

### Scanner Backtesting
- **`GET /api/backtest/scanner?engine=inflection|transition&days=14&minScore=N`** — evaluates **persisted daily rows** against forward returns. No lookahead: scores are read, not recomputed. Groups by state, alert state, score bucket and signal flags, with each bucket's edge measured against the whole-cohort average. Window is bounded by the 14-day table purge, which the response reports.
- **`POST /api/backtest/inflection`** — re-scores history from live data. Reaches further back, but quote/fundamental fields are as-of-now, so Institutional Participation (15% of the composite) carries lookahead. The response says so.
- **`GET /api/cron/hit-rates`** (03:20 UTC Tue-Sat) — persists forward-return hit rates for **Inflection and Transition** into `scanner_hit_rates`. `?engine=`, `?lookback=`, `?dryRun=true`. Logic in `src/lib/backtest/daily-hit-rates.ts`.
- **Read `avg_excess_return_pct`, not `avg_return_pct`.** An absolute average return is uninterpretable without the tape: Transition's `is_stronger` signals averaged −4.5% over the three weeks to 2026-09-22 while QQQ returned +5.1%. Migration 034 adds the benchmark (SPY over the identical holding window), median, win-rate-vs-benchmark and the sample date span.
- **Entry is the close ON `scan_date`, not the row's `price` column.** That column holds the *prior* session's close — the 01:45/01:55 UTC crons read yesterday's bar — so pricing entries off it books a fill nobody could have taken. Exit prices come from Yahoo rather than the table, because a ticker only appears on days it qualified and reading exits from the table would restrict the sample to names that kept qualifying.
- **Two tables, two definitions of "hit".** `source = 'signal_outcomes'` rows (ew/squeeze/confluence/prerun, written by `/api/cron/outcomes`) score target hits; `source = 'daily_table'` rows score forward returns. Do not average them together.
- **`total_signals` on a `daily_table` row counts EPISODES, not ticker-days** (migration 035). A name sitting in one state for 15 sessions used to contribute 15 overlapping windows on the same move — which did not merely inflate `n`, it weighted the mean toward names that persist in the scan, i.e. the ones already working. Collapsing to state entries moved Transition's 14d all-signal excess from −0.78% to −1.61% and turned `HIGHER_LOW_FORMATION` from the board's only positive bucket (+0.88%) into a losing one (−1.63%). Compare `distinct_tickers` against `total_signals`: close together means independent names, far apart means repetition.
- **Never blend `scanner_version`.** `is_stronger` requires `runner_score >= 50` and V2 rows carry `runner_score: 0`, so the flag is not the same predicate across the Aug 19 2026 boundary. `computeDailyHitRates()` scopes to the newest version present and records it on every row.
- **PostgREST truncates an unranged `select` at 1000 rows and reports no error.** At 150-300 rows per `scan_date` that is ~4 days of a 90-day lookback. `loadSignals()` pages explicitly; any new query over these tables must too.
- **Calibrate after, not before.** Any change to a shared feature field shifts every score distribution, so re-tune `classifyStage`/`classifyState` thresholds only once the inputs are settled.

### Component Trend (`/prerun/trend`)

Matrix of one component score per ticker per scan, over `/api/trend`. Served from the 90-day scan tables; past retention it falls through to the never-purged `component_history` archive.

**Version scoping, not blending.** The window is scoped to the newest `scanner_version` in it and the dropped dates are reported in the UI. This page blended silently until 2026-09-22: `days=30` reached 2026-08-13 and `days=90` reached 2026-08-04, both crossing the 08-18 V3 boundary, so one `Chg` number differenced two incompatible measurements and one percentile ramp ranked them together. A window sitting **entirely** in V2 scopes to V2 — internally consistent is the test, not "newest globally".

⚠️ **The component trend largely restates the price move underneath it — do not re-propose highlighting "rising" without new evidence.** The page shipped a badge *and* an emerald row tint on "Seller Exhaustion and Demand both rising", asserting an edge nothing had checked. Measured over all V3 rows, episode-collapsed per the migration-035 rule, forward 5 scans as excess vs the cohort:

| | signal | price-matched control | increment |
|---|---|---|---|
| Both rising (Inflection / Transition) | −0.30% / −0.39% | −0.36% / −0.48% | **+0.06 / +0.09pp** |
| Overall rising | −1.08% / −1.39% | −1.31% / −1.59% (price up) | −0.61 / −0.68pp |
| Price down, score up | +2.03% / +2.23% | +1.85% / +1.76% (price down) | +0.19 / +0.47pp |

The badge is **not backwards, it is uninformative**. Score-rising is *better* than "price simply rose", so the first reading of this — that rising components predict underperformance — was price mean-reversion misattributed to the components. Within-price-state increments flip sign across horizons (3/5/10/15) and between the two engines, which is the same disqualifying pattern as the rejected breadth-velocity study. **"Price down, score up" is not a promotion candidate either**: almost all of its apparent edge is the price-down control. Badges are therefore descriptive (`◉ BOTH UP`, `PX↓ SC↑`) and uncoloured, and the row tint is gone.

**Grade against a price-composition-matched control, never against "all names".** Every name is in the all-names bucket on every scan, so episode-collapsing it keeps only each ticker's *first appearance* — 812 observations whose −0.75% mean is an artefact of when names entered the scan, not the cohort (whose mean is ~0 by construction). That degenerate baseline manufactured +0.45pp of edge for a signal carrying +0.06pp. `compositionMatchedControl()` blends each price state's own control weighted by the signal's mix; guarded by `outcomes.test.ts`.

**`?asOf=` exists so the page can grade itself.** Anchored to the newest scan there is no "after", so no row can ever carry an outcome — which is how an unchecked claim survived in the UI for a month. Anchoring back `FORWARD_SCANS` gives a real `Fwd` column, and `/api/trend/scorecard` reports each badge's record. Survivorship applies and is printed: a forward return needs the name still in the scan at exit, which flatters the falling buckets and leaves the rising ones conservative.

**`src/lib/trend/outcomes.ts` is isomorphic and must stay that way** — the client page imports `FORWARD_SCANS`, `scoreTrend` and `priceState` from it. `scorecard.ts` is `server-only`; moving a runtime value there passes `tsc` and vitest and then fails the Turbopack build.

### Top-Down Screen (`/prerun/topdown`)

Six conditions, **all required**, over `GET /api/topdown`. Answers "is this name being bought, inside something being bought, inside something being bought" and then "is there a trade here". Files: `src/lib/topdown/{chain,screen,engine,types}.ts`, thresholds in `TOP_DOWN` in `sector-rotation/config.ts`.

| # | Condition | Measure |
|---|---|---|
| 1 | Sector > SPY | sector ETF, 20d relative return > 0 **and** RS line above its own 20d SMA |
| 2 | Industry > sector | industry ETF vs its GICS parent, same two tests |
| 3 | Stock > industry | stock vs its industry ETF, same two tests |
| 4 | Setup | near breakout (within 3% of the prior 50-bar high) **or** 50d reclaim within 10 bars **or** coil (ATR5/ATR20 < 0.85 and 10-bar range <= 8%) |
| 5 | Volume **and** RS expanding | 5d/50d average volume > 1.0 **and** RS-line slope > 0 |
| 6 | Clean risk | stop = recent swing low, <= 3 ATR and <= 12% away; ATR% >= 3; <= 3 ATR above the 20d |

⚠️ **NOT CALIBRATED.** Every threshold is a stated starting point. No forward-return study stands behind this screen — a pass means the six conditions hold, nothing more. The ranking is `stock.rel` (rung 3), which is a **display order, not a score**. Do not add a composite score here without a study; that is the mistake the `/prerun/trend` section records.

**The sector universe is flat and this needs a hierarchy.** `getSectorForSymbol()` answers "which ONE basket owns this symbol" — right for a `sector` column, wrong for a cascade, since it collapses the two rungs being compared (NVDA resolves to SMH and loses XLK; AAPL to XLK and loses IGV). `chain.ts` reads the **industry from basket membership** and the **sector from `SUB_SECTOR_PARENT`**, demoting `PRIMARY_SECTOR` to a tie-breaker between two industries that both list the symbol.

`SUB_SECTOR_PARENT` was completed from 10 entries to **19** and is now total: every equity basket is either a key (industry) or a value (one of the 11 roots), never both and never neither. `industry-chain` assertions in `chain.test.ts` fail the build on an orphan, so a new basket cannot silently become a root sector of its own and have its members graded at rung 1 against it. **`category` in SECTOR_UNIVERSE does not decide this** — SMH, IGV and XBI are filed as `gics_sector` and are industries.

**The chain never disagrees with the canonical sector.** CEG is pinned to `utilities` and listed in AIQ; reading membership graded it Technology while every scanner row calls it Utilities. An industry must roll up to the symbol's canonical root or it is a thematic overlap, not its industry — so CEG reports `industryEtf: null` and cannot clear rung 2. Locked by a test over every sector symbol. **Coverage is a basket-list gap, not a verdict:** 8 industry ETFs are member-less (`stocks: []` — DRAM, EUV, CIBR, WGMI, DTCR, BOTZ, NLR, QTUM) and 4 roots (XLB, XLC, XLP, XLU) have no industry beneath them at all, so names there can never qualify. Both lists are in `diagnostics`, and `failedAt` reports `NO_INDUSTRY` rather than dropping the row. **The hardware mega-caps are the third gap:** there is no Technology Hardware or Communications Equipment basket, so after the 2026-09-25 GICS realignment pulled them out of IGV, `AAPL` and `TDY` report `industryEtf: null` and can never clear rung 2. That is the honest reading — grading Apple against a software index was the alternative — but it means the screen is structurally blind to tech hardware. `CSCO` still resolves, to AIQ, because AI & Robotics is the only industry basket left that lists it.

**Two measures were specified wrong on the first pass and the fixes are load-bearing.** Both were caught by running the screen, not by tests:

- **Volume is gated on a LEVEL, not a slope.** The 5-bar slope of relative volume rejected **33 of 34** names on the 2026-09-23 semiconductor board. It asks whether volume is still *accelerating*, which is false on nearly every bar after the event: INTC cleared its base on 09-21 on 191.6M shares (1.75x its 50d average), then printed 108.4M and 85.1M — negative slope, so the test threw out the name whose volume had just expanded most. `volExpansion` (5d avg / 50d avg) separates INTC (1.29) from NVDA (0.94) correctly. `rvolSlope` is still reported, never gated.
- **Stop distance is measured in ATRs, not percent.** A flat `riskPct <= 8` is incoherent with `MIN_ATR_PCT = 3`: the screen selects FOR volatility and then demands a stop 1.3 ATR away on a 6%-ATR name (inside the noise), while the same 8% is 3.4 ATR on a 2.4%-ATR name. `MAX_RISK_ATR` (3.0) is the gate; `MAX_RISK_PCT` (12) survives as an absolute ceiling only. Fixing both moved expansion 1→10 and risk 3→8 of 34.

⚠️ **Do not reuse `computeRSAcceleration` from `rotation-tracker.ts` for "RS expanding".** Its `(s5−e5) − (s20−e20)` differences a 5-bar cumulative relative gain against a 20-bar one, so the larger term sets the sign. Measured: steady outperformer **−4.78**, genuinely accelerating **−14.19**, stalling while the industry ran **+9.00** — it ranks the worst case highest. Same family as the `rsAccel = pctFrom50 − pctFrom200` trap the API CLAUDE.md records. This screen gates on the RS-line slope, which separates all three correctly, and reports the rate-normalised form (`rel5/5 − rel20/20`) ungated because it sits within rounding of zero for constant-rate outperformance. `screen.test.ts` asserts the signs so the formula cannot be reinstated as the gate.

**Other deliberate choices:** the breakout reference high **excludes the current bar** (including it is self-satisfying — the `computeTriggerLevel` trap); a swing low requires its immediate neighbours to be **strictly** higher (accepting ties makes every bar of a flat stretch a swing low, yielding a 0.1% stop that passes everything); `pctFromAth` is **not** an extension test here (it would contradict condition 4 — a breakout to new highs *is* the setup), so extension is ATRs above the 20d; `stop: null` is a **measured** failure (searched, none found) and does not set `complete: false`.

**The cascade is also the cost control.** Rungs 1-2 come from 23 ETF charts (SPY + 11 sectors + 11 industries); stock charts are fetched only beneath industries clearing both. Typically ~35-80 charts against the ~460 a flat scan needs. Industry charts are fetched even when the parent sector fails — 11 calls to turn "nothing qualified" into "nothing qualified, and here is which industries led their sector".

**`diagnostics.failedAtCounts` is mandatory reading.** A narrow tape and a broken gate both render as an empty board; "22 of 25 stopped at STOCK_RS" is a market observation, "25 of 25 stopped at RISK" is a bug — which is exactly how the two errors above were found. `?all=true` returns every screened name with its readings so the thresholds can be argued with rather than tuned against the only visible number, the result count.

**`screen.ts` and `types.ts` are isomorphic and must stay that way** — the page imports `TOP_DOWN_STAGES` and the reading types from them. Only `engine.ts` is `server-only`.

**Params:** `?focus=true` (FOCUS_LIST only), `?all=true` (include rejections). No cron, no persistence, no Telegram — it is a live screen.

### Focus List
`src/data/focus-list.ts` — separates **the names you scan** (~464) from **the names you trade** (109). The universe stays wide so the scanners can still notice a name *entering* the tradeable set; the noise is filtered at the output, where a rejected name is one query away instead of gone.

**One hand-owned list. `FOCUS_LIST` + `isFocusTicker()`, nothing else** — no scoring, no override sets, no precedence. Membership *is* the answer. Add a ticker to see it, delete it to stop. Isomorphic (no `server-only`) so pages and the nightly Telegram read the same list.

**Seeded 2026-08-18** by measuring a 1y daily history for all 302 scanned members of the technology, semiconductor, software, health care, financial, consumer-discretionary, AI, aerospace, defense and space baskets, screening on **ATR% >= 3.0 · avg dollar volume >= $300M/day · price >= $15**. 154 cleared it; the seed took the top of each sector by tradeability (ATR% x log10 dollar volume), **capped per sector** — an uncapped global rank comes back ~60% semis, which defeats a rotation-driven system. **No momentum term:** a list that reads recent performance needs rebuilding every regime turn and drops exactly the names that are basing before they run.

Why ATR% is the discriminator: below ~3% a 3-5 day swing does not clear its own slippage — which is what most SCAN_EXCLUSIONS comments ("ATR% ~1.0%") are really saying. The $300M bar is ~2x the universe gate; raising it further selects for mega-cap, not tradeability, and starves every sector except semis and software.

**32 hand-additions on 2026-08-18** put back the large-cap core the ATR%-weighted cap had squeezed out (semis AVGO/TSM/ASML/QCOM/TXN/ADI; software CRWD/PANW/SNOW/ADBE/CRM/INTU/MDB/ZS/OKTA; consumer BKNG/ABNB/DASH/MELI/EBAY/LULU). A further 10 came from baskets the seed never drew from — communication services (APP/RDDT/RBLX/SPOT), the datacenter-buildout industrials (FIX/PWR), CEG (same AI-power trade as VST/NRG but filed under utilities), MNST/CELH, and CRCL — plus SPCX, which had been dropped by a 60-bar history minimum despite carrying the second-heaviest dollar volume in the universe. Several sectors now exceed the generator caps and five sectors exist that the script does not generate — expected, since the cap governs what the script *proposes*, not what the list holds. **`CRCL` is in no sector basket**, so it reports as "Other" on scanner rows.

`node scripts/measure-focus-candidates.mjs` re-measures and prints a fresh block. Treat it as a suggestion to diff against — the list is hand-owned, not generated. The inline ATR%/volume comments record why each name qualified; they are not live.

**Tests** (`focus-list.test.ts`) guard the failure mode that matters: every focus ticker must be in `buildScanUniverse()`. Adding a ticker to the focus list does **not** add it to the universe — an unreachable name sits there looking active while being structurally invisible.

**Wired into:**
- **Nightly Telegram** — `★ FOCUS` section at the top carries the only full two-line blocks (ticker, RS, sector, tier, runner score, scanner labels). Tiers 5/4/3 collapse to one line of names each, `★` marking focus members and `*` marking new. Tiers 2/1 stay counts. A focus name always appears in full above, so collapsing never hides one.
- **`/prerun/inflection-daily`, `/prerun/transition-daily`** — Focus toggle beside High Conviction.

Note the **second Telegram message** (`DETAIL_CAP`, per-scanner breakdowns, sent separately at route.ts:969) was left untouched — it is still full-length.

### Component Slot Breakdown
`inflection_daily.component_slots` / `transition_daily.component_slots` (JSONB, migration 027) carry the per-slot parts behind each component score, keyed by component:

```
{"demand":[{"label":"pocket_pivots","earned":0,"possible":24,"hasData":true,"pct":0},
           {"label":"rvol_trajectory","earned":12,"possible":16,"hasData":true,"pct":75}]}
```

**Why:** a component score cannot be attributed. "demand_score = 20" does not say whether volume was flat, whether there were no pocket pivots, or whether OBV could not be measured — and those lead to different decisions. V2 exposed `accum_score` and `volume_score` separately; V3 merged them into `demand_score` and lost the granularity, despite computing strictly more slots than V2 did (six for demand alone against V2's two).

**No scoring change.** The slots always existed and were summed before persisting; this names and stores them. `slot-breakdown.test.ts` asserts the slots reproduce the component score they explain.

`ScoreSlot.label` is **required**, so the compiler proves all 70 slots are named — an unnamed slot persists an unattributable number. `hasData` is kept rather than collapsed to zero: "measured, and the answer is no" must stay distinct from "could not measure", or downstream consumers reintroduce the bug `nullNeutralScore` prevents. **Labels are schema** — renaming one breaks saved queries.

### Catalyst Tags
`catalyst_tags` (migration 028) holds hand-entered dated events — readouts, earnings, court rulings — that no price scanner can see. MRNA is the motivating case: flat at $63 for a week with five scanners on it, then +117% on 9.5x volume from a clinical readout.

- **Never purged.** Scan rows are derived and reproducible; these are typed by hand and often entered weeks ahead, beyond the 14-day window.
- **Free-text `event_type`**, not an enum — the catalysts that matter are the ones nobody anticipated a category for.
- **Auth required on read and write.** An open POST would let anyone write rows that appear in the nightly Telegram; a tracked catalyst is a trading intention, not public information.
- **UI:** `/catalysts`. Badge component `catalyst-badge.tsx`; date arithmetic shared with the server via `lib/catalyst-date.ts` so Telegram and the page can never disagree by a day.
- **Alert behaviour:** see `src/app/api/CLAUDE.md` — a catalyst within 5 days promotes a focus name past the tier gate.

## Open Items
- **Preset-resume may be redundant** with ~470 ticker universe fitting in single pass.
- **NDX100 next rebalance:** September 2026 — update `src/data/index-tiers.ts`.
- **ADDITIONAL_MEMBERS:** Review quarterly. Last cleanup 2026-07-11.
