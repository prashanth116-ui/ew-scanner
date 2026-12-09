/**
 * Stage 2 — cache 2y of daily OHLCV for the scan universe, every sector/industry
 * ETF and SPY.
 *
 * 2y covers the 90-day discovery window, the 12-month out-of-sample window before
 * it, and ~250 bars of lookback context before that (needed for 1-year ATH,
 * overhead supply and 200-day trend features).
 *
 * One file per symbol, skipped if present, so a re-run is cheap and an interrupted
 * run resumes. Delete data/bars/ to force a refresh.
 *
 * Delisted and acquired names 404. That is survivorship bias, recorded in the
 * README rather than hidden: a name that left the index before today is absent
 * from the universe entirely, so its moves are invisible to this study.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { DATA, BARS_DIR } from "./lib.mjs";

const RANGE = process.argv[2] ?? "2y";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const CONCURRENCY = 8;

mkdirSync(BARS_DIR, { recursive: true });
const { universe, etfs } = JSON.parse(readFileSync(DATA("universe.json"), "utf8"));
const all = [...new Set(["SPY", "QQQ", ...etfs, ...universe])];
console.log(`${all.length} symbols, range ${RANGE}`);

// Index lists carry the dotted form (BRK.B); Yahoo only accepts the dashed one.
const toYahoo = (s) => s.split(".").join("-");
const safe = (s) => s.replace(/[^A-Za-z0-9]/g, "_");

async function fetchOne(sym) {
  const f = new URL(`${safe(sym)}.json`, BARS_DIR);
  if (existsSync(f)) return "cached";
  try {
    const r = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${toYahoo(sym)}?range=${RANGE}&interval=1d`,
      { headers: { "User-Agent": UA } },
    );
    if (!r.ok) return `http ${r.status}`;
    const res = (await r.json())?.chart?.result?.[0];
    if (!res?.timestamp) return "no data";
    const q = res.indicators.quote[0];
    const out = { sym, t: [], o: [], h: [], l: [], c: [], v: [] };
    for (let i = 0; i < res.timestamp.length; i++) {
      if (q.close[i] == null || q.volume[i] == null) continue;
      out.t.push(res.timestamp[i]);
      out.o.push(q.open[i] ?? q.close[i]);
      out.h.push(q.high[i] ?? q.close[i]);
      out.l.push(q.low[i] ?? q.close[i]);
      out.c.push(q.close[i]);
      out.v.push(q.volume[i]);
    }
    if (out.c.length < 60) return `short ${out.c.length}`;
    writeFileSync(f, JSON.stringify(out));
    return "ok";
  } catch (e) {
    return `err ${e.message}`;
  }
}

const tally = {};
let done = 0;
async function worker(queue) {
  for (;;) {
    const sym = queue.pop();
    if (!sym) return;
    const res = await fetchOne(sym);
    const key = res.startsWith("ok") || res === "cached" ? res : "FAILED";
    tally[key] = (tally[key] ?? 0) + 1;
    if (key === "FAILED") (tally.failedList ??= []).push(`${sym}:${res}`);
    if (++done % 50 === 0) console.log(`  ${done}/${all.length}`);
  }
}
const queue = [...all];
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker(queue)));
console.log(JSON.stringify(tally, null, 1));
