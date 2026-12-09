/**
 * Stage 7 — infer the earnings calendar from the tape.
 *
 * WHY: Finnhub's free tier returns only forward-looking rows from
 * /calendar/earnings — 370 of 421 cached files came back empty, and every date it
 * did return sits in 2026-09..2026-10. Historical report dates are a paid feature.
 * Without them the study cannot separate "this chart predicted a move" from "this
 * company reported", which is the difference between an edge and a calendar.
 *
 * HOW: a report shows up in the tape as a gap on volume. Detect bars where the
 * overnight gap is large in ATR terms AND volume expands, then keep one per
 * ~quarter. The spacing of what this finds is the test of whether it works: real
 * reports land about 63 trading days apart, so a detector picking up random
 * volatility produces a wide, low-median spacing distribution instead.
 *
 * TWO OUTPUTS, deliberately different:
 *
 *   reportBars      — post-hoc. Used ONLY to split moves into earnings-driven and
 *                     not. Looks inside the move window, so it can never be a
 *                     feature.
 *   expectedNext    — point-in-time. From reports detected BEFORE the signal bar
 *                     plus their median spacing, when is the next one due? A trader
 *                     knows this (dates are announced weeks ahead), so it is a fair
 *                     predictor, and it is the honest version of "earnings is coming".
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { DATA, BARS_DIR, iso, atrArr, median } from "./lib.mjs";

const GAP_ATR = 0.6;      // overnight gap, in ATR20
const VOL_MULT = 1.25;    // volume vs the 50-bar average
const MIN_SPACING = 40;   // sessions; a quarter is ~63, so this keeps one per report

const files = readdirSync(BARS_DIR);
const out = {};
const spacings = [];
let detected = 0;

for (const f of files) {
  const b = JSON.parse(readFileSync(new URL(f, BARS_DIR), "utf8"));
  if (!b.sym) continue;
  const { t, o, h, l, c, v } = b;
  const atr = atrArr(h, l, c, 20);
  const rep = [];
  let lastIdx = -Infinity;
  for (let i = 51; i < c.length; i++) {
    const a = atr[i - 1];
    if (!a || a <= 0) continue;
    const gap = Math.abs(o[i] - c[i - 1]) / a;
    const v50 = v.slice(i - 50, i).reduce((x, y) => x + y, 0) / 50;
    if (gap < GAP_ATR || v50 <= 0 || v[i] / v50 < VOL_MULT) continue;
    if (i - lastIdx < MIN_SPACING) continue;
    if (rep.length) spacings.push(i - lastIdx);
    rep.push({ i, date: iso(t[i]), gapAtr: gap, volMult: v[i] / v50 });
    lastIdx = i;
    detected++;
  }
  out[b.sym] = { reports: rep, dates: t.map(iso) };
}

const sp = spacings.filter((x) => Number.isFinite(x));
console.log(`symbols ${Object.keys(out).length}  detected report bars ${detected}  (~${(detected / Object.keys(out).length).toFixed(1)} per symbol over 2y)`);
console.log(`spacing sessions: median ${median(sp)}  p25 ${sp.sort((a, b) => a - b)[Math.floor(sp.length * 0.25)]}  p75 ${sp[Math.floor(sp.length * 0.75)]}`);
console.log(`a real quarterly cadence is ~63 sessions; 8 quarters fit in a 2y window so ~7-8 per symbol is the target`);

writeFileSync(DATA("earnings-inferred.json"), JSON.stringify(out));

// Spot check against reporting months that are common knowledge, since there is no
// ground-truth calendar to score against. MSFT reports late Jan/Apr/Jul/Oct; AAPL
// late Jan/Apr/Jul and early Nov; NVDA late Feb/May/Aug/Nov.
for (const s of ["MSFT", "AAPL", "NVDA", "JPM"]) {
  if (out[s]) console.log(`${s}: ${out[s].reports.map((r) => `${r.date}(${r.gapAtr.toFixed(1)}atr,${r.volMult.toFixed(1)}x)`).join("  ")}`);
}
