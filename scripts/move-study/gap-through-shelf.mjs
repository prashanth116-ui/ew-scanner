/**
 * The open IS the filter. How many focus names on 2026-10-07 gapped down
 * THROUGH their nearest shelf -- and how many of those reclaimed it?
 */
import fs from "node:fs";
const src = fs.readFileSync("src/data/focus-list.ts", "utf8");
const TICKERS = [...src.matchAll(/^\s*"([A-Z.]{1,6})",/gm)].map(m => m[1]);
const WINDOW = 20, CLUSTER_ATR = 0.25, MIN_TESTS = 2;

async function daily(sym) {
  const u = `https://query1.finance.yahoo.com/v8/finance/chart/${sym.replace(".","-")}?range=6mo&interval=1d`;
  const r = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) return null;
  const res = (await r.json())?.chart?.result?.[0];
  if (!res?.timestamp) return null;
  const q = res.indicators.quote[0], out = [];
  res.timestamp.forEach((ts, i) => {
    if (q.close[i] == null || q.open[i] == null) return;
    out.push({ d: new Date(ts*1000).toISOString().slice(0,10), o:q.open[i], h:q.high[i], l:q.low[i], c:q.close[i] });
  });
  return out;
}
const atrAt = (b, i, n=14) => { let s=0,k=0;
  for (let j=i-n+1;j<=i;j++){ if(j<1)continue;
    s+=Math.max(b[j].h-b[j].l,Math.abs(b[j].h-b[j-1].c),Math.abs(b[j].l-b[j-1].c)); k++; }
  return k?s/k:null; };

function shelfBelow(b, i) {                       // evaluated on bar i (prior close)
  const atr = atrAt(b, i); if (!atr) return null;
  const win = b.slice(i-WINDOW+1, i+1), tol = CLUSTER_ATR*atr;
  const cands = [...new Set(win.map(x=>x.l))].filter(l => l < b[i].c).sort((a,z)=>z-a);
  for (const lvl of cands) {
    const n = win.filter(x => Math.abs(x.l-lvl) <= tol).length;
    if (n >= MIN_TESTS) return { shelf: lvl, tests: n, atr };
  }
  return null;
}

const rows = [];
for (const t of TICKERS) {
  const b = await daily(t);
  await new Promise(r=>setTimeout(r,55));
  if (!b || b.length < 40) continue;
  const i = b.findIndex(x => x.d === "2026-10-07");
  if (i < WINDOW + 15) continue;
  const s = shelfBelow(b, i-1); if (!s) continue;
  const prev = b[i-1].c, t0 = b[i];
  const gapPct = 100*(t0.o - prev)/prev;
  rows.push({ t, gapPct, shelf: s.shelf, tests: s.tests, atr: s.atr,
              open: t0.o, low: t0.l, close: t0.c,
              gappedThrough: t0.o < s.shelf,
              reclaimed: t0.o < s.shelf && t0.c > s.shelf,
              fromOpen: 100*(t0.c - t0.o)/t0.o });
}

console.log(`\nfocus names with a resolvable shelf: ${rows.length}`);
const g15 = rows.filter(r => r.gapPct <= -1.5);
console.log(`gapped down >= 1.5%:            ${g15.length}`);
const thru = rows.filter(r => r.gappedThrough);
console.log(`opened BELOW the nearest shelf: ${thru.length}`);
const rec = thru.filter(r => r.reclaimed);
console.log(`...and closed back above it:    ${rec.length}\n`);

console.log("opened below shelf (the 09:30 watch list), by gap size:");
console.log("tkr    gap%    open      shelf   tests   low      close    open->close");
for (const r of thru.sort((a,z)=>a.gapPct-z.gapPct)) {
  console.log(r.t.padEnd(6) + r.gapPct.toFixed(2).padStart(7) + r.open.toFixed(2).padStart(10) +
    r.shelf.toFixed(2).padStart(10) + String(r.tests).padStart(6) + r.low.toFixed(2).padStart(10) +
    r.close.toFixed(2).padStart(10) + (r.fromOpen>=0?"  +":"  ") + r.fromOpen.toFixed(2) + "%" +
    (r.reclaimed ? "  RECLAIMED" : "") + (r.t==="MU" ? "  <== MU" : ""));
}
const avg = a => a.length ? (a.reduce((s,r)=>s+r.fromOpen,0)/a.length).toFixed(2) : "-";
console.log(`\nmean open->close:  reclaimed ${avg(rec)}%   failed ${avg(thru.filter(r=>!r.reclaimed))}%   all focus ${avg(rows)}%`);
