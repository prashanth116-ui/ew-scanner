/**
 * Stage 6 — does any precursor actually carry information?
 *
 * Framed as binary classification, not as "what did the movers look like". Every
 * eligible bar is an observation; the label is whether a >=6 ATR move starts on the
 * next bar. Describing the movers alone is the trap: on a strong tape hundreds of
 * names show expansion, so "most movers had X" is compatible with X having no edge.
 *
 * FOUR METHODOLOGICAL COMMITMENTS, each earned by a study in CLAUDE.md that died
 * without it:
 *
 * 1. TWO-WAY STRATIFIED EXPECTATION (date x sector). Moves cluster on dates — 66 of
 *    110 discovery moves start in the last fortnight of July — so a feature merely
 *    correlated with "late July" beats a pooled base rate. They also cluster by
 *    sector, and the strongest-looking features here (industry breadth, industry RS)
 *    are only DEFINED for the 36% of names that sit under an industry ETF, which are
 *    concentrated in tech, semis, software and biotech. Date-stratification alone
 *    would hand those features the whole sector effect. The null is therefore
 *    raked over both margins:
 *
 *        p(bar) = p(date) * p(sector) / p(overall)
 *
 *    `lift` in every table below is observed / this expectation. The date-only lift
 *    is kept beside it so the size of the sector confound is visible rather than
 *    silently corrected away.
 *
 * 2. CUTS FITTED ON DISCOVERY ONLY. Quintile boundaries come from the 90-day window
 *    and are applied unchanged to the 12 months before it. Re-fitting per window
 *    would make every feature look stable.
 *
 * 3. MONOTONICITY OVER PEAK BUCKET. A single flattering quintile is what 45 features
 *    x 5 buckets on 110 events produces by construction. `vel3 >= +15pp` being worse
 *    than `>= +10pp` is the shape that disqualified breadth velocity.
 *
 * 4. MULTIPLE-COMPARISON ACCOUNTING, PRINTED. At |z| >= 2 roughly 4.6% of tested
 *    buckets pass by chance. That expected count is reported next to the observed
 *    one, so "34 survived" can be read against "13 were free".
 *
 * Output: console tables, plus data/analysis.json.
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { DATA, BARS_DIR, iso, quantile } from "./lib.mjs";

const FEAT = DATA("features.ndjson");
if (!existsSync(FEAT)) throw new Error("run stage 5 first (MOVE_STUDY=1 npx vitest run scripts/move-study/5-features.test.ts)");
const PCT_MODE = process.argv.includes("--pct");   // robustness: the >=20% definition
// The purest form of the question the study was asked: with no report inside the
// window, is there anything in the chart that precedes the move? Stratification and
// quintile cuts are recomputed INSIDE this pool, so the comparison is move-starters
// against quiet bars of the same kind, not against the earnings-driven majority.
const NO_EARN = process.argv.includes("--no-earnings");

const { config } = JSON.parse(readFileSync(DATA("moves.json"), "utf8"));
const WINDOWS = config.WINDOWS;

const rows = readFileSync(FEAT, "utf8").trim().split("\n").map((l) => JSON.parse(l));

// ── join forward magnitude and the move label for the chosen definition ──
const barBy = new Map();
for (const b of JSON.parse(readFileSync(DATA("bars-labelled.json"), "utf8"))) barBy.set(`${b.sym}|${b.date}`, b);

// ── earnings: Nasdaq report dates (ground truth, last 4 quarters), tape-inferred fallback ──
const nasDir = new URL("./data/nasdaq-earnings/", import.meta.url);
const earnBy = new Map(), earnSrc = new Map();
if (existsSync(nasDir)) {
  for (const f of readdirSync(nasDir)) {
    const e = JSON.parse(readFileSync(new URL(f, nasDir), "utf8"));
    if (e.dates?.length) { earnBy.set(e.sym, e.dates); earnSrc.set(e.sym, "nasdaq"); }
  }
}
const inferred = existsSync(DATA("earnings-inferred.json")) ? JSON.parse(readFileSync(DATA("earnings-inferred.json"), "utf8")) : {};
for (const [sym, v] of Object.entries(inferred)) {
  if (!earnBy.has(sym) && v.reports?.length) { earnBy.set(sym, v.reports.map((r) => r.date)); earnSrc.set(sym, "inferred"); }
}
const barDates = new Map();
for (const f of readdirSync(BARS_DIR)) {
  const b = JSON.parse(readFileSync(new URL(f, BARS_DIR), "utf8"));
  if (b.sym) barDates.set(b.sym, b.t.map(iso));
}

const shift = (d, days) => new Date(new Date(d).getTime() + days * 86400000).toISOString().slice(0, 10);
for (const r of rows) {
  const b = barBy.get(`${r.sym}|${r.date}`);
  r.magATR = b?.magATR ?? null;
  r.magPct = b?.magPct ?? null;
  r.isStart = (PCT_MODE ? b?.labelPct : b?.label) === "start";
  r.mag = PCT_MODE ? r.magPct : r.magATR;
  r.window = r.date >= WINDOWS.discovery[0] && r.date <= WINDOWS.discovery[1] ? "discovery"
    : r.date >= WINDOWS.validation[0] && r.date <= WINDOWS.validation[1] ? "validation" : null;

  const ds = barDates.get(r.sym), es = earnBy.get(r.sym);
  if (ds && es) {
    const from = ds[r.i], to = ds[Math.min(r.i + config.HORIZON - 1, ds.length - 1)];
    // The reaction lands the session after the report, so the window opens a day early.
    r.earningsInWindow = es.some((d) => d >= shift(from, -2) && d <= to);
    r.earningsSrc = earnSrc.get(r.sym);
    // Point-in-time counterpart: how long since the last report. Past ~55 sessions a
    // company is due, and a trader knows the date weeks ahead — a fair predictor,
    // unlike `earningsInWindow`, which looks inside the move window.
    const past = es.filter((d) => d < from);
    const lastRep = past.length ? past[past.length - 1] : null;
    r.daysSinceReport = lastRep ? Math.round((new Date(from) - new Date(lastRep)) / 86400000) : null;
    r.dueForEarnings = r.daysSinceReport != null ? r.daysSinceReport >= 80 : null;
  } else {
    r.earningsInWindow = null; r.daysSinceReport = null; r.dueForEarnings = null; r.earningsSrc = null;
  }
}

const pool = NO_EARN ? rows.filter((r) => r.earningsInWindow === false) : rows;
const D = pool.filter((r) => r.window === "discovery");
const V = pool.filter((r) => r.window === "validation");
const nStarts = (a) => a.filter((r) => r.isStart).length;
console.log(`definition: ${PCT_MODE ? ">= 20% in 10 sessions" : ">= 6 ATR in 10 sessions"}${NO_EARN ? "   POOL: no earnings report inside the window" : ""}`);
console.log(`features ${rows.length} rows / ${new Set(rows.map((r) => r.sym)).size} symbols`);
console.log(`earnings: ${[...earnSrc.values()].filter((x) => x === "nasdaq").length} symbols from Nasdaq, ${[...earnSrc.values()].filter((x) => x === "inferred").length} inferred, ${(100 * rows.filter((r) => r.earningsInWindow != null).length / rows.length).toFixed(0)}% of rows covered`);
console.log(`discovery ${D.length} bars / ${nStarts(D)} starts (${(100 * nStarts(D) / D.length).toFixed(2)}%)   validation ${V.length} bars / ${nStarts(V)} starts (${(100 * nStarts(V) / V.length).toFixed(2)}%)`);

// ── stratified expectations ──
function strata(pool, key) {
  const m = new Map();
  for (const r of pool) {
    const k = key(r) ?? "?";
    const e = m.get(k) ?? { n: 0, s: 0, mag: 0, magN: 0 };
    e.n++; if (r.isStart) e.s++;
    if (r.mag != null) { e.mag += r.mag; e.magN++; }
    m.set(k, e);
  }
  return m;
}
function model(pool) {
  const byDate = strata(pool, (r) => r.date);
  const bySector = strata(pool, (r) => r.rootEtf);
  const all = { n: pool.length, s: nStarts(pool) };
  const magRows = pool.filter((r) => r.mag != null);
  const allMag = magRows.reduce((a, r) => a + r.mag, 0) / Math.max(1, magRows.length);
  const pAll = all.s / Math.max(1, all.n);
  return {
    pAll, allMag,
    // Date-only expectation, kept so the sector confound stays visible.
    p1: (r) => { const d = byDate.get(r.date); return d && d.n ? d.s / d.n : pAll; },
    // Raked over both margins.
    p2: (r) => {
      const d = byDate.get(r.date), s = bySector.get(r.rootEtf ?? "?");
      const pd = d && d.n ? d.s / d.n : pAll;
      const ps = s && s.n ? s.s / s.n : pAll;
      return pAll > 0 ? Math.min(1, (pd * ps) / pAll) : 0;
    },
    m2: (r) => {
      const d = byDate.get(r.date), s = bySector.get(r.rootEtf ?? "?");
      const md = d && d.magN ? d.mag / d.magN : allMag;
      const ms = s && s.magN ? s.mag / s.magN : allMag;
      return md + ms - allMag;
    },
  };
}

function evaluate(pool, subset, mod) {
  const n = subset.length;
  if (!n) return null;
  const obs = subset.filter((r) => r.isStart).length;
  let e1 = 0, e2 = 0;
  for (const r of subset) { e1 += mod.p1(r); e2 += mod.p2(r); }
  const wm = subset.filter((r) => r.mag != null);
  const magObs = wm.reduce((a, r) => a + r.mag, 0);
  let magExp = 0;
  for (const r of wm) magExp += mod.m2(r);
  return {
    n, obs,
    lift1: e1 > 0 ? obs / e1 : null,
    lift: e2 > 0 ? obs / e2 : null,
    z: e2 > 0 ? (obs - e2) / Math.sqrt(e2) : null,
    precision: (100 * obs) / n,
    recall: (100 * obs) / Math.max(1, nStarts(pool)),
    magDelta: wm.length ? (magObs - magExp) / wm.length : null,
  };
}

const BOOLEAN = [
  "aboveSma50", "aboveSma200", "squeezed", "emaConverging", "closeLocationFlat",
  "chochDetected", "chochHolding", "bosDetected", "bosHolding",
  "ictSslRaid", "ictFvg", "ictBslUnbroken", "ictCisd", "ictInvalidated",
  "rsAbove20Sma", "isFocus", "ewValid", "earningsInWindow", "dueForEarnings",
];
const CATEGORICAL = ["structureBias", "structuralBias", "ictState", "ictStateWeekly", "ewDir", "rootEtf"];
const CONTINUOUS = [
  "atrPct", "dollarVol20", "distSma50Atr", "distSma200Atr", "pctFromAth252", "pctTo50BarHigh",
  "posIn20Range", "ret5", "ret10", "ret20", "rsi14", "atrRatio5v20", "range10Pct",
  "volRatioLast", "volExpansion5v50", "rvolTrajectory", "pocketPivots", "absorption",
  "closeLocationMean", "rangeAsymmetry", "moneyFlowPersistence", "structuralSpring",
  "obvRangePos", "overheadSupply", "higherLowCount", "higherHighCount", "lowerLowCount",
  "lowerHighCount", "distToTriggerAtr", "ictStateBarsAgo", "ictRetracement",
  "ictEntryRetracement", "ictDistToBslPct", "ewScore", "rel20Spy", "rel5Spy",
  "relIndustry20", "sectorVsSpy20", "industryVsSector20", "sectorBreadth", "industryBreadth",
  "daysSinceReport",
];

const mD = model(D), mV = model(V);
const results = [];
const fmt = (x, d = 2) => (x == null ? "  -  " : x.toFixed(d));

function addResult(feature, bucket, pred) {
  const a = evaluate(D, D.filter(pred), mD), b = evaluate(V, V.filter(pred), mV);
  if (!a || !b || a.n < 40 || b.n < 40) return;
  results.push({ feature, bucket, disc: a, val: b });
}

for (const f of BOOLEAN) for (const val of [true, false]) addResult(f, String(val), (r) => r[f] === val);
for (const f of CATEGORICAL) {
  for (const lv of [...new Set(pool.map((r) => r[f]).filter((x) => x != null))].slice(0, 14)) {
    addResult(f, String(lv), (r) => r[f] === lv);
  }
}
const cuts = {};
for (const f of CONTINUOUS) {
  const vals = D.map((r) => r[f]).filter((x) => typeof x === "number" && Number.isFinite(x));
  if (vals.length < 500) continue;
  const q = [0.2, 0.4, 0.6, 0.8].map((p) => quantile(vals, p));
  cuts[f] = q;
  const edges = [-Infinity, ...q, Infinity];
  for (let k = 0; k < 5; k++) {
    const lo = edges[k], hi = edges[k + 1];
    addResult(f, `Q${k + 1} [${fmt(lo)},${fmt(hi)})`, (r) => typeof r[f] === "number" && r[f] >= lo && r[f] < hi);
  }
}

const survived = results.filter((r) =>
  r.disc.lift != null && r.val.lift != null &&
  Math.sign(r.disc.lift - 1) === Math.sign(r.val.lift - 1) &&
  Math.abs(r.val.z) >= 2 && r.val.n >= 200
);

const header = "feature".padEnd(21) + "bucket".padEnd(25) +
  "|  disc n  lift    z |   val n  lift    z  | dateOnly | prec% | rec% | magD";
const line = (r) =>
  r.feature.padEnd(21) + r.bucket.slice(0, 24).padEnd(25) +
  `| ${String(r.disc.n).padStart(6)} ${fmt(r.disc.lift)} ${fmt(r.disc.z, 1).padStart(5)} ` +
  `| ${String(r.val.n).padStart(6)} ${fmt(r.val.lift)} ${fmt(r.val.z, 1).padStart(5)} ` +
  `|   ${fmt(r.val.lift1)}   | ${fmt(r.val.precision).padStart(5)} | ${fmt(r.val.recall, 1).padStart(4)} | ${fmt(r.val.magDelta)}`;

const bar = "=".repeat(140);
console.log(`\n${bar}\nSTRONGEST PRECURSORS — same direction in both windows, |z|>=2 out of sample, date x sector stratified\n${bar}`);
console.log(header);
for (const r of [...survived].sort((a, b) => b.val.lift - a.val.lift).slice(0, 25)) console.log(line(r));

console.log(`\n${bar}\nSTRONGEST SUPPRESSORS — same test, lift below 1: conditions under which moves do NOT start\n${bar}`);
console.log(header);
for (const r of [...survived].sort((a, b) => a.val.lift - b.val.lift).slice(0, 15)) console.log(line(r));

const discSig = results.filter((r) => r.disc.z != null && Math.abs(r.disc.z) >= 2);
const flipped = discSig.filter((r) => r.val.lift != null && Math.sign(r.disc.lift - 1) !== Math.sign(r.val.lift - 1));
console.log(`\n${bar}\nFAILED OUT OF SAMPLE — significant on the 90 days, opposite sign on the prior year\n${bar}`);
console.log(header);
for (const r of flipped.sort((a, b) => Math.abs(b.disc.z) - Math.abs(a.disc.z)).slice(0, 15)) console.log(line(r));
console.log(`${flipped.length} of ${discSig.length} discovery-significant buckets flipped sign`);

console.log(`\n${bar}\nMONOTONE FEATURES — lift ordered across all five quintiles in BOTH windows\n${bar}`);
const mono = [];
for (const f of Object.keys(cuts)) {
  const qs = [1, 2, 3, 4, 5].map((k) => results.find((r) => r.feature === f && r.bucket.startsWith(`Q${k} `)));
  if (qs.some((x) => !x)) continue;
  const dl = qs.map((x) => x.disc.lift), vl = qs.map((x) => x.val.lift);
  const up = (a) => a.every((x, i) => i === 0 || x >= a[i - 1]);
  const down = (a) => a.every((x, i) => i === 0 || x <= a[i - 1]);
  const dir = up(dl) && up(vl) ? "rising" : down(dl) && down(vl) ? "falling" : null;
  if (dir) mono.push({ f, dir, dl, vl });
}
for (const m of mono) console.log(`${m.f.padEnd(21)} ${m.dir.padEnd(8)} disc ${m.dl.map((x) => x.toFixed(2)).join(" ")}   val ${m.vl.map((x) => x.toFixed(2)).join(" ")}`);
if (!mono.length) console.log("(none)");

// ── conjunctions: does stacking the survivors beat any one of them ──
console.log(`\n${bar}\nCONJUNCTIONS — the best surviving conditions stacked, scored on VALIDATION only\n${bar}`);
const top = [...survived].filter((r) => r.val.lift > 1).sort((a, b) => b.val.lift - a.val.lift).slice(0, 8);
const predOf = (r) => {
  const c = cuts[r.feature];
  const qm = /^Q(\d) /.exec(r.bucket);
  if (qm && c) {
    const edges = [-Infinity, ...c, Infinity];
    const k = Number(qm[1]) - 1;
    return (x) => typeof x[r.feature] === "number" && x[r.feature] >= edges[k] && x[r.feature] < edges[k + 1];
  }
  const b = r.bucket;
  return (x) => String(x[r.feature]) === b;
};
const conj = [];
for (let i = 0; i < top.length; i++) {
  for (let j = i + 1; j < top.length; j++) {
    if (top[i].feature === top[j].feature) continue;
    const p = (x) => predOf(top[i])(x) && predOf(top[j])(x);
    const a = evaluate(D, D.filter(p), mD), b = evaluate(V, V.filter(p), mV);
    if (!b || b.n < 100) continue;
    conj.push({ feature: `${top[i].feature}+${top[j].feature}`, bucket: `${top[i].bucket.slice(0, 10)} & ${top[j].bucket.slice(0, 10)}`, disc: a ?? { n: 0 }, val: b });
  }
}
console.log(header);
for (const r of conj.sort((a, b) => b.val.lift - a.val.lift).slice(0, 12)) console.log(line(r));
if (!conj.length) console.log("(no pair kept >= 100 validation bars)");

// ── earnings decomposition ──
console.log(`\n${bar}\nEARNINGS DECOMPOSITION — can a chart precursor even apply?\n${bar}`);
for (const [name, pool] of [["discovery", D], ["validation", V]]) {
  const known = pool.filter((r) => r.earningsInWindow != null && r.earningsSrc === "nasdaq");
  const withE = known.filter((r) => r.earningsInWindow), without = known.filter((r) => !r.earningsInWindow);
  const s = (a) => a.filter((r) => r.isStart).length;
  if (!known.length) { console.log(`${name}: no Nasdaq-covered rows`); continue; }
  console.log(`${name}: ${s(known)} starts over ${known.length} bars (Nasdaq-covered symbols only)`);
  console.log(`   report inside the 10-session window: ${String(s(withE)).padStart(4)}/${String(withE.length).padStart(6)} bars = ${(100 * s(withE) / Math.max(1, withE.length)).toFixed(2)}% start a move`);
  console.log(`   no report in the window:             ${String(s(without)).padStart(4)}/${String(without.length).padStart(6)} bars = ${(100 * s(without) / Math.max(1, without.length)).toFixed(2)}%`);
  console.log(`   ${(100 * s(withE) / Math.max(1, s(known))).toFixed(0)}% of moves contain a report, on ${(100 * withE.length / known.length).toFixed(0)}% of bars  =>  rate ratio ${((s(withE) / Math.max(1, withE.length)) / Math.max(1e-9, s(without) / Math.max(1, without.length))).toFixed(2)}x`);
}

console.log(`\n${bar}\nMULTIPLE-COMPARISON ACCOUNTING\n${bar}`);
console.log(`buckets tested         ${results.length}`);
console.log(`survived the full test ${survived.length}`);
console.log(`expected by chance     ${(results.length * 0.0455).toFixed(0)} at |z|>=2 before the both-windows and n>=200 filters`);
console.log(`discovery-significant  ${discSig.length}, of which ${flipped.length} flipped sign out of sample (${(100 * flipped.length / Math.max(1, discSig.length)).toFixed(0)}%)`);

writeFileSync(DATA(PCT_MODE ? "analysis-pct.json" : "analysis.json"), JSON.stringify({
  definition: PCT_MODE ? "pct20" : "atr6", cuts,
  results: results.map((r) => ({ feature: r.feature, bucket: r.bucket, disc: r.disc, val: r.val })),
  survived: survived.map((r) => ({ feature: r.feature, bucket: r.bucket, discLift: r.disc.lift, valLift: r.val.lift, valZ: r.val.z, valN: r.val.n, valPrec: r.val.precision, valRecall: r.val.recall })),
  mono, conj: conj.slice(0, 20),
}, null, 1));
console.log(`\nwrote ${PCT_MODE ? "data/analysis-pct.json" : "data/analysis.json"}`);
