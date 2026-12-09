# Big-move precursor study

What precedes a big move, and can any of it be used forward? Measured over the 90 days
to 2026-09-26, then re-tested on the 12 months before that.

```bash
node 1-universe.mjs            # parse buildScanUniverse() + baskets out of src/data
node 2-fetch.mjs               # cache 2y daily OHLCV, ~524 symbols, a few minutes
node 3-moves.mjs               # label every bar: does a >=6 ATR move start here?
node 4-earnings.mjs            # Finnhub earnings — SUPERSEDED, free tier has no history
node 7-earnings-infer.mjs      # fallback: infer report dates from gaps on volume
node 8-earnings-nasdaq.mjs     # real report dates, last 4 quarters, no key needed
MOVE_STUDY=1 npx vitest run 5-features.test.ts    # 72 point-in-time features per bar
node 6-analyze.mjs                                # the study
node 6-analyze.mjs --pct                          # robustness: >=20% definition
node 6-analyze.mjs --no-earnings                  # the pure chart-pattern question
```

`data/` is generated and gitignored. Stages 2, 7 and 8 skip what they already have.

## Why the engines are called rather than re-derived

Stage 5 runs inside vitest, which is the load-bearing design decision. `calcAbsorption`,
`calcPocketPivots`, `calcOverheadSupply`, `analyzeMarketStructure`, `runICTEngine`,
`countWaves` and the rest are pure functions over OHLCV arrays, but they sit behind
`import "server-only"`, and `vitest.config.ts` is the only place that stubs it. Running
there means the study measures the **shipped** engines, not a paraphrase of them — the
drift risk `scripts/rotation-backtest/README.md` warns about in its own re-derived stages.

Every one of those functions reads the tail of the array it is given, so evaluating bar
`i` is `fn(arr.slice(0, i))`. Point-in-time by construction; no lookahead is reachable
even by accident.

`universe-parity.test.ts` asserts the stage-1 parse against the real exports, so a
reformatted Set in `src/data` cannot silently shrink the universe. It skips when `data/`
is absent, and it runs in the normal suite.

## The sample

| | discovery | validation |
|---|---|---|
| window | 2026-06-29 → 2026-09-26 | 2025-09-01 → 2026-06-28 |
| sessions | 54 | 206 |
| move episodes | 110 across 103 names | 687 across 348 names |
| eligible bars | 24,630 | 91,724 |
| base rate | 0.45% of bars start a move | 0.75% |

A move is `(max(high[t..t+9]) − close[t−1]) / ATR20[t−1] >= 6`. Episodes, not bar-days:
bars t+1..t+9 see the same forward high, so the scan records the first qualifying bar and
skips the window — the error migration 035 fixed in the hit-rate tables.

Median move 6.5 ATR / +23.3%, median adverse excursion before the peak 0.51 ATR, median
bars-to-peak 10 (i.e. most are still running at the window edge). Largest: MRNA 2026-08-06
at 33.9 ATR / +214%.

## Findings

### 1. Two thirds of the last 90 days' big moves were earnings reactions

| | discovery | validation |
|---|---|---|
| moves with a report inside the window | **68%** | 36% |
| share of bars with a report in window | 20% | 16% |
| start rate, report in window | 1.54% | 1.69% |
| start rate, no report | 0.18% | 0.56% |
| rate ratio | **8.7x** | **3.0x** |

This is the whole explanation for the date clustering: 66 of the 110 discovery moves start
between 2026-07-15 and 2026-07-31, which is Q2 reporting season. The 90-day window the
study was asked about happens to be an unusually earnings-dominated one — 68% against
36% for the prior year — so anything fitted on it alone is fitted mostly to the calendar.

### 2. The earnings cycle is the only monotone precursor found

`daysSinceReport` — calendar days since the last report, known at the signal bar — is the
single feature whose lift orders correctly across all five quintiles in **both** windows:

| quintile | discovery lift | validation lift |
|---|---|---|
| Q1 <16 days | 0.43 | 0.49 |
| Q2 16–34 | 0.51 | 0.74 |
| Q3 34–55 | 0.67 | 0.94 |
| Q4 55–76 | 0.81 | 1.08 |
| Q5 >=76 days | **1.64** | **1.38** |

Q5 is the fortnight *before* the next report; Q1 is the fortnight after one. Moves are
roughly three times as likely in the former as the latter. This is point-in-time and
actionable — report dates are announced weeks ahead — and it is the one result in the study
with a clean shape rather than a single flattering bucket.

### 3. Industry context beats every chart pattern tested

After stratifying on date **and** sector, the surviving non-earnings precursors are:

| feature | val lift | date-only lift | val z | precision | base |
|---|---|---|---|---|---|
| industryBreadth Q5 (>80% of basket above 50d) | 1.84 | 2.27 | 4.8 | 1.76% | 0.75% |
| industryVsSector20 Q5 (industry leading its GICS root by >5.8%) | 1.56 | 1.89 | 3.3 | 1.47% | |
| industryBreadth Q4 (67–81%) | 1.51 | 1.83 | 4.0 | 1.53% | |
| isFocus (on FOCUS_LIST) | 1.30 | 1.51 | 4.4 | 1.12% | |
| ret5 Q2 (a mild pullback, −4.2% to −1.2%) | 1.29 | 1.25 | 3.6 | 1.02% | |

The gap between the two lift columns is the sector-composition confound. It is large
because `industryBreadth` is only *defined* for the 36% of names sitting under an industry
ETF, and those are concentrated in tech, semis, software and biotech. Date-stratification
alone credits the feature with the whole sector effect; raking over both margins removes
about a fifth of it. The feature survives that, which is the point of measuring it.

Note what the `ret5` bucket says: a **mild pullback** precedes moves (lift 1.29) while a
**mild rally** suppresses them (`ret5` Q4, +1.2% to +4.2%, lift 0.72). Buying strength on a
five-day view was the worst of the five buckets in both windows.

### 4. Compression does not precede expansion — it suppresses it

| feature | disc lift | val lift |
|---|---|---|
| `atrRatio5v20` Q1 (<0.80 — the tightest coils) | 0.50 | 0.81 |
| `squeezed = true` (the app's own flag) | 0.90 | 0.88 |
| `range10Pct` Q1 (10-bar range <7.3%) | 0.99 | 0.85 |

This contradicts the premise behind the Compression component in both scanner engines
(15% of Inflection, 10% of Transition) and behind condition 4's coil test in the top-down
screen.

It is **not** an artefact of ATR-normalising the move, which was the obvious objection —
a coiled name has an ATR20 inflated relative to its current range, so 6 ATR is a taller
hurdle for exactly the names the hypothesis is about. Re-run under the `>=20%` definition,
which has no such interaction, the sign holds: `atrRatio5v20` Q5 (already **expanding**,
>1.12) comes out positive at 1.15. Both yardsticks say the same thing — expansion already
underway precedes the move; tightness does not.

### 5. ICT and Elliott Wave contributed nothing

Of 264 buckets tested, the ICT ladder produced exactly one survivor and it is negative
(`ictStateBarsAgo` Q2, lift 0.61). No ladder state, no SSL raid, no FVG, no CISD, no
BSL distance, no premium/discount read passed. Elliott Wave produced one survivor, also
negative: `ewScore` Q4 (92–100, the cleanest wave counts) at lift 0.75.

Consistent with the earlier finding that ICT qualifies rather than discovers: as a *timing*
signal for a big move on the daily and weekly timeframes, it carries nothing here. The
intraday family (1h/4h) was not tested — see caveats.

### 6. Half of what the 90 days showed was wrong

**12 of 24 buckets significant at |z| >= 2 on the discovery window flipped sign out of
sample.** Among them:

| feature | disc lift | val lift |
|---|---|---|
| `sectorBreadth` Q2 (41–52%) | 1.68 | 0.80 |
| `overheadSupply` Q5 (>72% of volume above price) | 1.52 | 0.80 |
| `distSma200Atr` Q1 (deeply below the 200d) | 1.44 | 0.77 |
| `ewScore` Q1 (<62) | 1.57 | 0.91 |
| `ewDir` = down | 1.60 | 0.85 |
| `aboveSma200` = true | 0.72 | 1.11 |
| `volExpansion5v50` Q5 | 0.53 | 1.01 |

Had the study stopped at the 90 days it was asked about, these are the patterns it would
have reported. This table is the main argument for the out-of-sample stage.

### 7. On the earnings-free subsample, the chart says essentially nothing

Removing every bar with a report inside the window leaves 36 discovery starts and 442
validation starts. Re-running the whole battery on that pool: **8 of 264 buckets survive,
against 12 expected by chance at |z| >= 2.** That is a null result. The survivors are
industry breadth, focus-list membership, a mild pullback and low money-flow persistence —
none monotone, and none with discovery |z| above 1.5.

Best earnings-free combination, scored on validation only:

| screen | n | lift | precision | base | recall |
|---|---|---|---|---|---|
| industryBreadth Q4 + isFocus | 2,402 | 2.30 | 1.92% | 0.57% | 10.4% |
| industryBreadth Q4 + ret5 Q2 | 882 | 2.04 | 2.04% | | 4.1% |
| industryVsSector20 Q2 + moneyFlowPersistence Q1 | 648 | 3.09 | 2.01% | | 2.9% |

### The best fully point-in-time screen in the study

Combining the two things that did hold — the earnings cycle and industry context:

| screen | n (val) | lift | precision | base | recall |
|---|---|---|---|---|---|
| `dueForEarnings` (>=80 days since last report) + `industryBreadth` Q5 | 301 | **2.74** | **3.65%** | 0.75% | 1.6% |
| `daysSinceReport` Q5 + `industryBreadth` Q5 | 428 | 2.31 | 3.27% | | 2.0% |
| `dueForEarnings` + `ret5` Q2 | 1,577 | 2.13 | 2.41% | | 5.5% |

Read the recall column before getting excited. The best screen fires on 301 of 91,724
validation bars and catches 1.6% of the moves. It is a way to rank a watchlist, not a
system — and 11 hits is a small number to rest a threshold on.

## Multiple-comparison accounting

264 buckets tested. At |z| >= 2 about 12 pass by chance. 29 survived the full test
(both windows, same sign, n >= 200). So the survivor set is roughly 2.4x chance — the top
few (earnings window z=11.1, industry breadth z=4.8, daysSinceReport z=4.0) are safe by a
wide margin; everything clustered near z=2 should be read as noise until re-measured.

## Caveats

- **Survivorship.** The universe is today's `buildScanUniverse()`. Names that delisted
  before 2026-09-26 are absent, so their moves are invisible. SATS 404s and EA returns one
  bar — both dropped.
- **Earnings history is four quarters.** Nasdaq's public endpoint covers 2025-10 onward:
  the whole discovery window, and all but the first month of validation. 50 symbols it had
  no row for fell back to the tape-inferred detector, whose spot-checked precision is only
  ~50–60% (it gets MSFT's four report dates right and adds two false positives).
- **No fundamentals.** Market cap, institutional ownership, short float, insider buys and
  earnings surprises are as-of-now from Yahoo and Finnhub and cannot be replayed, so they
  are excluded rather than allowed to contaminate the study with lookahead. Institutional's
  and QFE's composites are therefore partly out of reach.
- **ICT ran on daily and weekly only.** The intraday family needs 1h charts for 480
  symbols over two years, which was not fetched. The conclusion in finding 5 is about the
  swing timeframes.
- **A move start is not an entry.** Nothing here models slippage, position sizing or exits,
  and the `magATR` outcome is maximum favourable excursion — the best price available in
  the window, not an achievable fill.
- **`daysSinceReport` is calendar days**, not sessions.
- **Discovery is one quarter.** 110 episodes over 54 sessions in an unusually
  earnings-heavy window. The validation sample is 6x larger and carries almost all of the
  statistical weight in every table above.

## What this says about the scanners

Nothing here is a recommendation to change a threshold — that would need the study to be
re-run per engine against each engine's own scored output, which the 14-day table
retention cannot currently supply. But three things are worth flagging:

1. **Compression is scored as a positive in both engines and measures as a negative here.**
   Worth a direct test before the next calibration pass.
2. **Nothing in the scanners reads the earnings calendar as a timing input**, and it is the
   strongest precursor in the study. `catalyst_tags` is hand-entered and `days_to_earnings`
   exists on `signal_outcomes` but gates nothing.
3. **Industry-relative context outperformed every single-name pattern tested**, which is an
   argument for the top-down screen's cascade and against flat per-ticker scanning — though
   the screen's rung-2 coverage gap (36% of names have an industry ETF) bounds how much of
   the universe can benefit.
