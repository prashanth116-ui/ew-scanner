/**
 * Stage 3 — find the big moves and label every bar.
 *
 * A move is ATR-normalised, per the study's chosen definition:
 *
 *     magnitude = (max(high[t .. t+9]) - close[t-1]) / ATR20[t-1]
 *     qualifies when magnitude >= 6.0
 *
 * ATR-normalising is the whole point. A flat percentage threshold selects for
 * high-ATR names mechanically, so a %-based study of "big moves" is really a
 * study of semis and biotech. Six ATR is a move a 3%-ATR name makes by running
 * 18% and a 1.5%-ATR name makes by running 9% — the same event in risk terms,
 * which is the unit the account feels.
 *
 * EPISODES, NOT BAR-DAYS. Bars t+1..t+9 see the same forward high, so a single
 * move qualifies ten times. Counting those as ten moves would weight the sample
 * toward names that keep qualifying — the exact error migration 035 fixed in the
 * hit-rate tables. The scan is greedy: record the FIRST qualifying bar, then skip
 * the whole forward window.
 *
 * Every bar is labelled start / in-move / none. Controls come from `none` bars
 * only: a bar in the middle of a move is not an example of "no move coming".
 *
 * Output: data/moves.json
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { DATA, BARS_DIR, iso, atrArr, smaArr, median, quantile, mean } from "./lib.mjs";

const HORIZON = 10;      // sessions the move has to happen in
const THRESHOLD = 6.0;   // ATRs
const PCT_THRESHOLD = 20;  // the robustness definition: >= 20% in the same 10 sessions
const MIN_PRICE = 10;    // universe floor, same as the app's quality gate

// Discovery is the 90 days the study was asked about; validation is the year before
// it, never fitted on. A move needs its full forward window, so starts stop 10
// sessions short of the last bar — reported rather than silently trimmed.
const WINDOWS = {
  discovery: ["2026-06-29", "2026-09-26"],
  validation: ["2025-09-01", "2026-06-28"],
};

const { universe, focus, sectors } = JSON.parse(readFileSync(DATA("universe.json"), "utf8"));
const focusSet = new Set(focus);
const safe = (s) => s.replace(/[^A-Za-z0-9]/g, "_");

// Canonical sector label per symbol, first-listed basket wins (only used for reporting).
const sectorOf = {};
for (const s of sectors) for (const sym of s.stocks) if (!sectorOf[sym]) sectorOf[sym] = s.displayName ?? s.id;

const have = new Set(readdirSync(BARS_DIR).map((f) => f.replace(/\.json$/, "")));
const episodes = [];
const bars = [];   // one row per eligible bar: the classification sample
let skipped = 0;

for (const sym of universe) {
  if (!have.has(safe(sym))) { skipped++; continue; }
  const b = JSON.parse(readFileSync(new URL(`${safe(sym)}.json`, BARS_DIR), "utf8"));
  const { t, o, h, l, c, v } = b;
  const n = c.length;
  const atr20 = atrArr(h, l, c, 20);
  const dv20 = smaArr(c.map((x, i) => x * v[i]), 20);

  const label = new Array(n).fill("none");
  const mag = new Array(n).fill(null);
  // Second, percentage-based definition, carried alongside purely as a robustness
  // check. ATR-normalising interacts with compression: a coiled name has an ATR20
  // inflated relative to its current range, so 6 ATR is a taller hurdle for exactly
  // the names a "coil precedes expansion" hypothesis is about. Any finding about
  // compression has to be re-tested against a definition that does not have that
  // interaction, or the conclusion could be an artefact of the yardstick.
  const magPct = new Array(n).fill(null);
  const labelPct = new Array(n).fill("none");

  // Greedy episode scan over the whole series; window membership decided later.
  for (let i = 21; i + HORIZON - 1 < n; i++) {
    const a = atr20[i - 1];
    if (!a || a <= 0 || c[i - 1] < MIN_PRICE) continue;
    let fwdHigh = -Infinity, fwdLow = Infinity, peakAt = i;
    for (let k = i; k < i + HORIZON; k++) {
      if (h[k] > fwdHigh) { fwdHigh = h[k]; peakAt = k; }
      if (l[k] < fwdLow) fwdLow = l[k];
    }
    const m = (fwdHigh - c[i - 1]) / a;
    mag[i] = m;
    if (m < THRESHOLD) continue;

    // Adverse excursion BEFORE the peak — separates a clean run from a violent
    // round trip that merely printed a high.
    let preLow = Infinity;
    for (let k = i; k <= peakAt; k++) if (l[k] < preLow) preLow = l[k];

    episodes.push({
      sym, sector: sectorOf[sym] ?? "Other", isFocus: focusSet.has(sym),
      t0: iso(t[i]), t0Index: i,
      entry: c[i - 1], atr20: a, atrPct: (100 * a) / c[i - 1],
      dollarVol20: dv20[i - 1],
      magATR: m,
      gainPct: (100 * (fwdHigh - c[i - 1])) / c[i - 1],
      maeATR: (c[i - 1] - preLow) / a,
      barsToPeak: peakAt - i + 1,
      gapPct: (100 * (o[i] - c[i - 1])) / c[i - 1],
      closeGainPct: (100 * (c[Math.min(i + HORIZON - 1, n - 1)] - c[i - 1])) / c[i - 1],
    });
    label[i] = "start";
    for (let k = i + 1; k < i + HORIZON && k < n; k++) label[k] = "in-move";
    i += HORIZON - 1;
  }

  // Independent greedy scan for the percentage definition — episode collapsing has to
  // follow each definition's own windows, not be borrowed from the other one.
  for (let i = 21; i + HORIZON - 1 < n; i++) {
    if (c[i - 1] < MIN_PRICE) continue;
    let fwdHigh = -Infinity;
    for (let k = i; k < i + HORIZON; k++) if (h[k] > fwdHigh) fwdHigh = h[k];
    const p = (100 * (fwdHigh - c[i - 1])) / c[i - 1];
    magPct[i] = p;
    if (p < PCT_THRESHOLD) continue;
    labelPct[i] = "start";
    for (let k = i + 1; k < i + HORIZON && k < n; k++) labelPct[k] = "in-move";
    i += HORIZON - 1;
  }

  for (let i = 21; i + HORIZON - 1 < n; i++) {
    const a = atr20[i - 1];
    if (!a || a <= 0 || c[i - 1] < MIN_PRICE) continue;
    bars.push({ sym, date: iso(t[i]), i, label: label[i], magATR: mag[i], magPct: magPct[i], labelPct: labelPct[i], price: c[i - 1], atrPct: (100 * a) / c[i - 1], dollarVol20: dv20[i - 1] });
  }
}

const inWindow = (d, w) => d >= WINDOWS[w][0] && d <= WINDOWS[w][1];
const out = { config: { HORIZON, THRESHOLD, MIN_PRICE, WINDOWS }, episodes, barCounts: {} };

console.log(`universe ${universe.length}, bars missing for ${skipped}`);
for (const w of Object.keys(WINDOWS)) {
  const eps = episodes.filter((e) => inWindow(e.t0, w));
  const bs = bars.filter((b) => inWindow(b.date, w));
  const starts = bs.filter((b) => b.label === "start").length;
  const none = bs.filter((b) => b.label === "none").length;
  const names = new Set(eps.map((e) => e.sym));
  const dates = new Set(bs.map((b) => b.date));
  out.barCounts[w] = { bars: bs.length, starts, none, inMove: bs.length - starts - none, dates: dates.size };
  console.log(`\n== ${w}  ${WINDOWS[w][0]} -> ${WINDOWS[w][1]}  (${dates.size} sessions)`);
  console.log(`   episodes ${eps.length} across ${names.size} names   focus-list ${eps.filter((e) => e.isFocus).length}`);
  console.log(`   eligible bars ${bs.length}  starts ${starts}  in-move ${bs.length - starts - none}  quiet ${none}`);
  console.log(`   BASE RATE: ${(100 * starts / (starts + none)).toFixed(2)}% of quiet-or-start bars begin a >=${THRESHOLD} ATR move`);
  if (eps.length) {
    console.log(`   magnitude ATR  med ${median(eps.map((e) => e.magATR)).toFixed(1)}  p90 ${quantile(eps.map((e) => e.magATR), 0.9).toFixed(1)}  max ${Math.max(...eps.map((e) => e.magATR)).toFixed(1)}`);
    console.log(`   gain %         med ${median(eps.map((e) => e.gainPct)).toFixed(1)}  p90 ${quantile(eps.map((e) => e.gainPct), 0.9).toFixed(1)}`);
    console.log(`   MAE ATR        med ${median(eps.map((e) => e.maeATR)).toFixed(2)}  p90 ${quantile(eps.map((e) => e.maeATR), 0.9).toFixed(2)}`);
    console.log(`   bars to peak   med ${median(eps.map((e) => e.barsToPeak))}   gap>3%: ${eps.filter((e) => e.gapPct > 3).length}`);
    console.log(`   ATR% of movers med ${median(eps.map((e) => e.atrPct)).toFixed(2)}  vs all eligible bars ${median(bs.map((b) => b.atrPct)).toFixed(2)}`);
  }
}

writeFileSync(DATA("moves.json"), JSON.stringify(out));
writeFileSync(DATA("bars-labelled.json"), JSON.stringify(bars));

const disc = episodes.filter((e) => inWindow(e.t0, "discovery")).sort((a, b) => b.magATR - a.magATR);
console.log(`\n== 25 largest discovery-window moves`);
console.log("   date        ticker  ATRs   gain%   ATR%   MAE   bars  sector");
for (const e of disc.slice(0, 25)) {
  console.log(`   ${e.t0}  ${(e.sym + (e.isFocus ? "*" : "")).padEnd(7)} ${e.magATR.toFixed(1).padStart(5)} ${e.gainPct.toFixed(1).padStart(7)} ${e.atrPct.toFixed(1).padStart(6)} ${e.maeATR.toFixed(2).padStart(5)} ${String(e.barsToPeak).padStart(5)}  ${e.sector}`);
}
console.log(`   (* = focus list)`);

const bySector = {};
for (const e of disc) bySector[e.sector] = (bySector[e.sector] ?? 0) + 1;
console.log(`\n== discovery moves by sector`);
for (const [s, k] of Object.entries(bySector).sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`   ${String(k).padStart(3)}  ${s}`);
