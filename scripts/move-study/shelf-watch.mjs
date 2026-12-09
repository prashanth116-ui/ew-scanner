/**
 * Point-in-time shelf screen: which focus names sit just above a multi-tested
 * floor? Run as of a given date using only bars up to it.
 *
 * Shelf   = lowest level in a 20-bar window with >=2 lows resting within
 *           0.25 ATR of it (ATR-scaled, per the SSL-tolerance finding).
 * Qualify = close is above that shelf by <= 1.0 ATR.
 */
import fs from "node:fs";

const src = fs.readFileSync("src/data/focus-list.ts", "utf8");
const TICKERS = [...src.matchAll(/^\s*"([A-Z.]{1,6})",/gm)].map(m => m[1]);
const WINDOW = 20, CLUSTER_ATR = 0.25, MAX_DIST_ATR = 1.0;
const MIN_TESTS = Number(process.env.MIN_TESTS ?? 2);

async function bars(sym) {
  const u = `https://query1.finance.yahoo.com/v8/finance/chart/${sym.replace(".", "-")}?range=1y&interval=1d`;
  const r = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) return null;
  const res = (await r.json())?.chart?.result?.[0];
  if (!res?.timestamp) return null;
  const q = res.indicators.quote[0];
  const out = [];
  res.timestamp.forEach((ts, i) => {
    if (q.close[i] == null || q.low[i] == null) return;
    out.push({ d: new Date(ts * 1000).toISOString().slice(0, 10), h: q.high[i], l: q.low[i], c: q.close[i] });
  });
  return out;
}

const atrAt = (b, i, n = 14) => {
  let s = 0, k = 0;
  for (let j = i - n + 1; j <= i; j++) { if (j < 1) continue;
    s += Math.max(b[j].h - b[j].l, Math.abs(b[j].h - b[j-1].c), Math.abs(b[j].l - b[j-1].c)); k++; }
  return k ? s / k : null;
};

/** Evaluate the screen at bar index i (i is the "tonight" bar; no lookahead). */
function screen(b, i) {
  const atr = atrAt(b, i);
  if (!atr) return null;
  const win = b.slice(i - WINDOW + 1, i + 1);
  const tol = CLUSTER_ATR * atr;
  let shelf = null, tests = 0;
  // NEAREST level BELOW price carrying >= MIN_TESTS touches. Taking the lowest
  // such level instead picks a floor from the far side of the window -- MU on
  // 10-06 resolved to 917.64 (3.0 ATR away) rather than its real 1022.90 shelf.
  const cands = [...new Set(win.map(x => x.l))].filter(l => l < b[i].c).sort((a, z) => z - a);
  for (const lvl of cands) {
    const n = win.filter(x => Math.abs(x.l - lvl) <= tol).length;
    if (n >= MIN_TESTS) { shelf = lvl; tests = n; break; }
  }
  if (shelf == null) return null;
  const close = b[i].c;
  const distAtr = (close - shelf) / atr;
  if (distAtr <= 0 || distAtr > MAX_DIST_ATR) return null;
  return { shelf, tests, close, atr, distAtr, distPct: 100 * (close - shelf) / close };
}

const data = {};
for (const t of TICKERS) {
  const b = await bars(t);
  if (b && b.length > 80) data[t] = b;
  await new Promise(r => setTimeout(r, 55));
}

// ── As of 2026-10-06 close ──
const AS_OF = "2026-10-06";
const hits = [];
for (const [t, b] of Object.entries(data)) {
  const i = b.findIndex(x => x.d === AS_OF);
  if (i < WINDOW + 15) continue;
  const s = screen(b, i);
  if (s) hits.push({ t, ...s });
}
hits.sort((a, z) => a.distAtr - z.distAtr);
console.log(`\n=== shelf watch as of ${AS_OF} close — ${hits.length} of ${Object.keys(data).length} focus names ===\n`);
console.log("ticker  close      shelf      tests  dist(ATR)  dist(%)  ATR%");
for (const h of hits) {
  console.log(
    h.t.padEnd(7) + h.close.toFixed(2).padStart(9) + h.shelf.toFixed(2).padStart(11) +
    String(h.tests).padStart(6) + h.distAtr.toFixed(2).padStart(10) +
    h.distPct.toFixed(2).padStart(9) + (100 * h.atr / h.close).toFixed(1).padStart(7) +
    (h.t === "MU" ? "   <== MU" : ""));
}

// ── How noisy is it day to day? ──
const ref = data["NVDA"] ?? Object.values(data)[0];
let tot = 0, days = 0;
for (let k = 60; k >= 1; k--) {
  const d = ref[ref.length - k].d;
  let n = 0;
  for (const b of Object.values(data)) {
    const i = b.findIndex(x => x.d === d);
    if (i < WINDOW + 15) continue;
    if (screen(b, i)) n++;
  }
  tot += n; days++;
}
console.log(`\nnightly list size over the last ${days} sessions: mean ${(tot / days).toFixed(1)} names`);
