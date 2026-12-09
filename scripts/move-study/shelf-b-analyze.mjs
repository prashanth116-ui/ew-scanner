/**
 * Does "gapped below a multi-tested shelf, then reclaimed it" carry an edge?
 *
 * Entry is a TIMESTAMP, not a condition on the close: the first 1h bar of the
 * session whose close is back above the shelf. Measuring open->close on days
 * that closed above the shelf is circular -- the sign is true by construction.
 *
 * Graded two ways:
 *   - excess vs SPY over the identical window, and
 *   - against a gap-bucket composition-matched control entered at the same
 *     clock time (first 1h bar close) on days that did NOT gap through a shelf.
 *
 * Episode-collapsed per the migration-035 rule: one event per name per
 * COLLAPSE sessions, so a name gapping into the same shelf three days running
 * contributes one observation, not three overlapping windows on one move.
 */
import fs from "node:fs";
import path from "node:path";

const DIR = process.env.CACHE_DIR;
const WINDOW = 20;
const CLUSTER_ATR = 0.25;
const MIN_TESTS = Number(process.env.MIN_TESTS ?? 2);
const COLLAPSE = Number(process.env.COLLAPSE ?? 5);
const HORIZONS = [0, 3, 5];
const GAP_BUCKETS = [[-99, -3], [-3, -2], [-2, -1], [-1, -0.25], [-0.25, 99]];
const bucketOf = (g) => GAP_BUCKETS.findIndex(([lo, hi]) => g > lo && g <= hi);

const etDate = (ts) => new Date(ts * 1000 - 4 * 3600 * 1000).toISOString().slice(0, 10);

function load(sym) {
  const f = path.join(DIR, sym.replace(".", "_") + ".json");
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null;
}

/** Group hourly bars into sessions keyed by ET date. */
function sessions(h) {
  const m = new Map();
  h.t.forEach((ts, i) => {
    const d = etDate(ts);
    if (!m.has(d)) m.set(d, []);
    m.get(d).push({ ts, o: h.o[i], c: h.c[i] });
  });
  return m;
}

function atrAt(d, i, n = 14) {
  let s = 0, k = 0;
  for (let j = i - n + 1; j <= i; j++) {
    if (j < 1) continue;
    s += Math.max(d.h[j] - d.l[j], Math.abs(d.h[j] - d.c[j - 1]), Math.abs(d.l[j] - d.c[j - 1]));
    k++;
  }
  return k ? s / k : null;
}

/** Nearest multi-tested low below close[i], from a WINDOW of daily bars ending at i. */
function shelfBelow(d, i) {
  const atr = atrAt(d, i);
  if (!atr) return null;
  const lows = d.l.slice(i - WINDOW + 1, i + 1);
  const tol = CLUSTER_ATR * atr;
  const cands = [...new Set(lows)].filter((l) => l < d.c[i]).sort((a, z) => z - a);
  for (const lvl of cands) {
    const n = lows.filter((x) => Math.abs(x - lvl) <= tol).length;
    if (n >= MIN_TESTS) return { shelf: lvl, tests: n, atr };
  }
  return null;
}

// ---- SPY reference ----
const spy = load("SPY");
const spySess = sessions(spy.hourly);
const spyDaily = new Map(spy.daily.t.map((ts, i) => [etDate(ts), spy.daily.c[i]]));
const spyDates = [...spyDaily.keys()];

/** SPY price at the last 1h bar at or before ts, within that session. */
function spyAt(date, ts) {
  const bars = spySess.get(date);
  if (!bars) return null;
  let best = null;
  for (const b of bars) if (b.ts <= ts) best = b.c;
  return best ?? bars[0].c;
}
function spyFwd(date, n) {
  const i = spyDates.indexOf(date);
  return i >= 0 && i + n < spyDates.length ? spyDaily.get(spyDates[i + n]) : null;
}

const signals = [];
const controls = [];

for (const f of fs.readdirSync(DIR)) {
  const sym = f.replace(".json", "").replace("_", ".");
  if (sym === "SPY") continue;
  const data = load(sym);
  if (!data) continue;
  const d = data.daily;
  const sess = sessions(data.hourly);
  const dIdx = new Map(d.t.map((ts, i) => [etDate(ts), i]));

  for (const [date, bars] of sess) {
    const i = dIdx.get(date);
    if (i == null || i < WINDOW + 15 || bars.length < 3) continue;
    const s = shelfBelow(d, i - 1);
    if (!s) continue;

    const prevClose = d.c[i - 1];
    const open = bars[0].o;
    const gapPct = (100 * (open - prevClose)) / prevClose;
    const b = bucketOf(gapPct);
    if (b < 0) continue;

    // Returns from a given entry price/time, as excess over SPY on the same window.
    const measure = (entryPx, entryTs) => {
      const out = {};
      for (const n of HORIZONS) {
        const ex = n === 0 ? d.c[i] : (i + n < d.c.length ? d.c[i + n] : null);
        if (ex == null) { out[n] = null; continue; }
        const sp0 = spyAt(date, entryTs);
        const sp1 = n === 0 ? spyDaily.get(date) : spyFwd(date, n);
        out[n] = (sp0 && sp1)
          ? (100 * (ex - entryPx)) / entryPx - (100 * (sp1 - sp0)) / sp0
          : null;
      }
      return out;
    };

    if (open < s.shelf) {
      const k = bars.findIndex((x) => x.c > s.shelf);
      if (k < 0) continue; // never reclaimed -> the rule never fires, not a loss
      signals.push({
        sym, date, idx: i, gapPct, b, tests: s.tests, bar: k,
        atrPct: (100 * s.atr) / prevClose,
        ex: measure(bars[k].c, bars[k].ts),
      });
    } else {
      controls.push({ sym, date, idx: i, gapPct, b, ex: measure(bars[0].c, bars[0].ts) });
    }
  }
}

/** One event per name per COLLAPSE sessions, using the daily bar index. */
function collapse(rows) {
  const bySym = new Map();
  for (const r of rows) {
    if (!bySym.has(r.sym)) bySym.set(r.sym, []);
    bySym.get(r.sym).push(r);
  }
  const out = [];
  for (const rs of bySym.values()) {
    rs.sort((a, z) => a.idx - z.idx);
    let last = -Infinity;
    for (const r of rs) {
      if (r.idx - last < COLLAPSE) continue;
      out.push(r);
      last = r.idx;
    }
  }
  return out;
}

function stat(rows, n) {
  const v = rows.map((r) => r.ex[n]).filter((x) => x != null);
  if (!v.length) return null;
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sorted = [...v].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const win = (100 * v.filter((x) => x > 0).length) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
  return { n: v.length, mean, med, win, t: sd > 0 ? mean / (sd / Math.sqrt(v.length)) : 0 };
}

/** Blend each gap bucket's control mean, weighted by the signal's bucket mix. */
function matched(sig, ctl, n) {
  const mix = {};
  let tot = 0;
  for (const r of sig) if (r.ex[n] != null) { mix[r.b] = (mix[r.b] || 0) + 1; tot++; }
  let acc = 0, wsum = 0;
  for (const [b, w] of Object.entries(mix)) {
    const g = ctl.filter((r) => r.b === Number(b) && r.ex[n] != null).map((r) => r.ex[n]);
    if (!g.length) continue;
    acc += (w / tot) * (g.reduce((a, x) => a + x, 0) / g.length);
    wsum += w / tot;
  }
  return wsum > 0.5 ? acc / wsum : null;
}

const sigC = collapse(signals);
const ctlC = collapse(controls);
const allDates = signals.map((r) => r.date).sort();

console.log("\n=== gap below a multi-tested shelf, then 1h reclaim ===");
console.log(`span ${allDates[0]} .. ${allDates[allDates.length - 1]}   MIN_TESTS=${MIN_TESTS}  collapse=${COLLAPSE} sessions`);
console.log(`raw signals ${signals.length} -> collapsed ${sigC.length} (${new Set(sigC.map((r) => r.sym)).size} distinct names)`);
console.log(`raw controls ${controls.length} -> collapsed ${ctlC.length}`);
const bs = sigC.map((r) => r.bar).sort((a, b) => a - b);
console.log(`entry bar in session: median ${bs[Math.floor(bs.length / 2)]}  (0 = first 1h bar, ends 10:30 ET)`);

console.log("\nexcess vs SPY over the identical window:");
console.log("horizon       n   signal    median    win%      t    matched ctl   increment");
for (const n of HORIZONS) {
  const s = stat(sigC, n);
  if (!s) continue;
  const m = matched(sigC, ctlC, n);
  const lbl = n === 0 ? "entry->EOD" : `entry->+${n}d`;
  console.log(
    lbl.padEnd(12) +
    String(s.n).padStart(4) +
    (s.mean.toFixed(2) + "%").padStart(9) +
    (s.med.toFixed(2) + "%").padStart(10) +
    (s.win.toFixed(0) + "%").padStart(8) +
    s.t.toFixed(2).padStart(7) +
    (m == null ? "         -" : (m.toFixed(2) + "%").padStart(14)) +
    (m == null ? "" : ((s.mean - m >= 0 ? "   +" : "   ") + (s.mean - m).toFixed(2) + "pp"))
  );
}

console.log("\nby gap bucket (entry->EOD excess):");
for (let b = 0; b < GAP_BUCKETS.length; b++) {
  const s = stat(sigC.filter((r) => r.b === b), 0);
  const c = stat(ctlC.filter((r) => r.b === b), 0);
  if (!s || s.n < 12) continue;
  const inc = c ? (s.mean - c.mean >= 0 ? "+" : "") + (s.mean - c.mean).toFixed(2) + "pp" : "-";
  console.log(`  gap ${String(GAP_BUCKETS[b][0]).padStart(3)}..${String(GAP_BUCKETS[b][1]).padStart(5)}%  n=${String(s.n).padStart(4)}  signal ${(s.mean.toFixed(2) + "%").padStart(7)}  win ${s.win.toFixed(0).padStart(2)}%  ctl ${c ? (c.mean.toFixed(2) + "%").padStart(7) : "      -"}  inc ${inc}`);
}

console.log("\nby shelf touch count (entry->EOD excess):");
for (const [lo, hi, lbl] of [[2, 2, "2"], [3, 3, "3"], [4, 99, "4+"]]) {
  const s = stat(sigC.filter((r) => r.tests >= lo && r.tests <= hi), 0);
  if (!s || s.n < 12) continue;
  console.log(`  tests ${lbl.padEnd(3)} n=${String(s.n).padStart(4)}  mean ${(s.mean.toFixed(2) + "%").padStart(7)}  median ${(s.med.toFixed(2) + "%").padStart(7)}  win ${s.win.toFixed(0)}%`);
}

console.log("\nby ATR bucket (entry->EOD excess):");
for (const [lo, hi] of [[0, 3], [3, 5], [5, 99]]) {
  const s = stat(sigC.filter((r) => r.atrPct >= lo && r.atrPct < hi), 0);
  if (!s || s.n < 12) continue;
  console.log(`  ATR ${lo}-${hi}%  n=${String(s.n).padStart(4)}  mean ${(s.mean.toFixed(2) + "%").padStart(7)}  median ${(s.med.toFixed(2) + "%").padStart(7)}  win ${s.win.toFixed(0)}%`);
}

// ---- reclaim rate, MU's own record, and where 2026-10-07 ranks ----
console.log("\nreclaim rate among gap-throughs (how many you watch per trade):");
{
  let thru = 0, rec = 0;
  for (const f of fs.readdirSync(DIR)) {
    const sym = f.replace(".json", "").replace("_", ".");
    if (sym === "SPY") continue;
    const data = load(sym); if (!data) continue;
    const d = data.daily, sess = sessions(data.hourly);
    const dIdx = new Map(d.t.map((ts, i) => [etDate(ts), i]));
    for (const [date, bars] of sess) {
      const i = dIdx.get(date);
      if (i == null || i < WINDOW + 15 || bars.length < 3) continue;
      const s = shelfBelow(d, i - 1); if (!s) continue;
      if (bars[0].o >= s.shelf) continue;
      thru++;
      if (bars.findIndex((x) => x.c > s.shelf) >= 0) rec++;
    }
  }
  console.log(`  gapped through ${thru}   reclaimed ${rec}  (${(100 * rec / thru).toFixed(0)}%)`);
}

const mu = signals.filter((r) => r.sym === "MU");
const muS = stat(mu, 0);
console.log(`\nMU's own record under this rule: n=${mu.length} fires, entry->EOD excess mean ${muS.mean.toFixed(2)}%, median ${muS.med.toFixed(2)}%, win ${muS.win.toFixed(0)}%`);

const today = signals.filter((r) => r.date === "2026-10-07");
const allEod = signals.map((r) => r.ex[0]).filter((x) => x != null).sort((a, b) => a - b);
const pct = (v) => (100 * allEod.filter((x) => x < v).length / allEod.length).toFixed(1);
console.log(`\n2026-10-07 fires: ${today.length}`);
for (const r of today.sort((a, z) => z.ex[0] - a.ex[0]).slice(0, 6)) {
  console.log(`  ${r.sym.padEnd(6)} entry bar ${r.bar}  excess ${r.ex[0].toFixed(2).padStart(6)}%  = ${pct(r.ex[0]).padStart(5)}th pctile of all ${allEod.length} fires`);
}
