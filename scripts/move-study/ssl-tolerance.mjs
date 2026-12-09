/**
 * How many daily sweep-and-reclaim events does each SSL cluster tolerance
 * admit, across the focus list? Answers whether ATR-scaling the tolerance
 * inflates signal count or just unblinds names like MU.
 */
import fs from "node:fs";

const src = fs.readFileSync("src/data/focus-list.ts", "utf8");
const tickers = [...src.matchAll(/^\s*"([A-Z.]{1,6})",/gm)].map(m => m[1]);
const LOOKBACK = 10, MIN_COUNT = 2;

async function bars(sym) {
  const u = `https://query1.finance.yahoo.com/v8/finance/chart/${sym.replace(".", "-")}?range=1y&interval=1d`;
  const r = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) return null;
  const j = await r.json();
  const res = j?.chart?.result?.[0];
  if (!res?.timestamp) return null;
  const q = res.indicators.quote[0];
  const out = [];
  res.timestamp.forEach((ts, i) => {
    if (q.close[i] == null || q.low[i] == null) return;
    out.push({ h: q.high[i], l: q.low[i], c: q.close[i] });
  });
  return out;
}

function atrAt(b, i, n = 14) {
  let s = 0, k = 0;
  for (let j = i - n + 1; j <= i; j++) {
    if (j < 1) continue;
    s += Math.max(b[j].h - b[j].l, Math.abs(b[j].h - b[j - 1].c), Math.abs(b[j].l - b[j - 1].c));
    k++;
  }
  return k ? s / k : null;
}

// A raid bar: low undercuts a pool of >=MIN_COUNT lows resting at the window
// extreme, and the bar closes back above that extreme.
function raids(b, tolFn) {
  let count = 0;
  for (let i = LOOKBACK + 15; i < b.length; i++) {
    const win = b.slice(i - LOOKBACK, i);
    const ext = Math.min(...win.map(x => x.l));
    const atr = atrAt(b, i - 1);
    if (!atr) continue;
    const tol = tolFn(ext, atr);
    const pool = win.filter(x => x.l <= ext * (1 + tol)).length;
    if (pool < MIN_COUNT) continue;
    if (b[i].l < ext && b[i].c > ext) count++;
  }
  return count;
}

const VARIANTS = {
  "flat 0.4% (shipped)": (ext) => 0.004,
  "flat 1.0%":           () => 0.010,
  "0.25 ATR":            (ext, atr) => (0.25 * atr) / ext,
  "0.35 ATR":            (ext, atr) => (0.35 * atr) / ext,
};

const totals = Object.fromEntries(Object.keys(VARIANTS).map(k => [k, 0]));
const perName = [];
for (const t of tickers) {
  const b = await bars(t);
  if (!b || b.length < 60) continue;
  const row = { t, atrPct: null, counts: {} };
  const a = atrAt(b, b.length - 1);
  row.atrPct = a ? (100 * a / b[b.length - 1].c) : null;
  for (const [k, fn] of Object.entries(VARIANTS)) {
    const c = raids(b, fn);
    row.counts[k] = c; totals[k] += c;
  }
  perName.push(row);
  await new Promise(r => setTimeout(r, 60));
}

console.log(`\nfocus names measured: ${perName.length} (1y of daily bars each)\n`);
console.log("board-wide daily sweep-and-reclaim events per year:");
for (const [k, v] of Object.entries(totals)) {
  console.log(`  ${k.padEnd(22)} ${String(v).padStart(5)} events   ${(v / perName.length).toFixed(1)}/name/yr`);
}
console.log("\nby ATR bucket (events/name/yr), shipped vs 0.25 ATR:");
const buckets = [[0, 3], [3, 5], [5, 99]];
for (const [lo, hi] of buckets) {
  const g = perName.filter(r => r.atrPct >= lo && r.atrPct < hi);
  if (!g.length) continue;
  const s = g.reduce((a, r) => a + r.counts["flat 0.4% (shipped)"], 0) / g.length;
  const n = g.reduce((a, r) => a + r.counts["0.25 ATR"], 0) / g.length;
  console.log(`  ATR ${lo}-${hi}%  n=${String(g.length).padStart(3)}   shipped ${s.toFixed(1)}   0.25ATR ${n.toFixed(1)}   x${(n / (s || 1)).toFixed(1)}`);
}
const mu = perName.find(r => r.t === "MU");
if (mu) console.log("\nMU:", JSON.stringify(mu.counts), "ATR%", mu.atrPct.toFixed(2));
