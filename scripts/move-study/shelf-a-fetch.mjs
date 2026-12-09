/**
 * Fetch and cache daily + hourly bars for the focus list and SPY.
 * Hourly gives a point-in-time intraday entry (first 1h close back above the
 * shelf); 2y is the longest range Yahoo serves at 1h.
 */
import fs from "node:fs";
import path from "node:path";

const OUT = process.env.CACHE_DIR;
fs.mkdirSync(OUT, { recursive: true });

const src = fs.readFileSync("src/data/focus-list.ts", "utf8");
const TICKERS = [...new Set([...src.matchAll(/^\s*"([A-Z.]{1,6})",/gm)].map(m => m[1]))];
const ALL = ["SPY", ...TICKERS];

async function grab(sym, range, interval) {
  const u = `https://query1.finance.yahoo.com/v8/finance/chart/${sym.replace(".", "-")}?range=${range}&interval=${interval}`;
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0" } });
      if (!r.ok) { await new Promise(x => setTimeout(x, 400)); continue; }
      const res = (await r.json())?.chart?.result?.[0];
      if (!res?.timestamp) return null;
      const q = res.indicators.quote[0];
      const out = { t: [], o: [], h: [], l: [], c: [], v: [] };
      res.timestamp.forEach((ts, i) => {
        if (q.close[i] == null || q.open[i] == null || q.low[i] == null) return;
        out.t.push(ts); out.o.push(q.open[i]); out.h.push(q.high[i]);
        out.l.push(q.low[i]); out.c.push(q.close[i]); out.v.push(q.volume[i] ?? 0);
      });
      return out;
    } catch { await new Promise(x => setTimeout(x, 400)); }
  }
  return null;
}

let ok = 0, miss = [];
for (const s of ALL) {
  const f = path.join(OUT, `${s.replace(".", "_")}.json`);
  if (fs.existsSync(f)) { ok++; continue; }
  const d = await grab(s, "2y", "1d");
  const h = await grab(s, "2y", "1h");
  if (!d || !h || d.t.length < 100 || h.t.length < 200) { miss.push(s); continue; }
  fs.writeFileSync(f, JSON.stringify({ sym: s, daily: d, hourly: h }));
  ok++;
  if (ok % 25 === 0) console.log(`  ${ok}/${ALL.length}`);
  await new Promise(r => setTimeout(r, 60));
}
console.log(`cached ${ok}/${ALL.length}` + (miss.length ? `  missing: ${miss.join(",")}` : ""));
