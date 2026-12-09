/**
 * Stage 8 — real earnings report dates from Nasdaq's public endpoint.
 *
 * Replaces stage 7's inferred calendar as the primary source. No key needed, and
 * `dateReported` is ground truth rather than a guess from the tape. It returns only
 * the last FOUR quarters, which covers 2025-10 onward — the whole discovery window
 * and all but the first month of validation. That gap is reported, not papered over.
 *
 * Stage 7's detector stays as the fallback for symbols Nasdaq has no row for, and as
 * the independent check on this one: for MSFT it found 2026-07-30, 2026-04-30 and
 * 2026-01-29 against Nasdaq's 7/29, 4/29 and 1/28 — the reaction bar is the session
 * after the report, which is exactly what a next-day gap detector should find.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { DATA } from "./lib.mjs";

const DIR = new URL("./data/nasdaq-earnings/", import.meta.url);
mkdirSync(DIR, { recursive: true });
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const { universe } = JSON.parse(readFileSync(DATA("universe.json"), "utf8"));
const safe = (s) => s.replace(/[^A-Za-z0-9]/g, "_");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// US format m/d/yyyy -> ISO
const toIso = (s) => {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s).trim());
  return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : null;
};

let ok = 0, cached = 0, failed = 0, dates = 0;
const CONCURRENCY = 4;
const queue = [...universe];
async function worker() {
  for (;;) {
    const sym = queue.pop();
    if (!sym) return;
    const f = new URL(`${safe(sym)}.json`, DIR);
    if (existsSync(f)) { cached++; continue; }
    try {
      const r = await fetch(`https://api.nasdaq.com/api/company/${encodeURIComponent(sym)}/earnings-surprise`, {
        headers: { "User-Agent": UA, Accept: "application/json" },
      });
      if (!r.ok) { failed++; await sleep(400); continue; }
      const j = await r.json();
      const rows = j?.data?.earningsSurpriseTable?.rows ?? [];
      const ds = rows.map((x) => toIso(x.dateReported)).filter(Boolean).sort();
      writeFileSync(f, JSON.stringify({ sym, dates: ds }));
      ok++; dates += ds.length;
    } catch { failed++; }
    if ((ok + cached + failed) % 50 === 0) console.log(`  ${ok + cached + failed}/${universe.length} ok=${ok} failed=${failed} dates=${dates}`);
    await sleep(250);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
console.log(`done: ok=${ok} cached=${cached} failed=${failed}  ${dates} report dates (${(dates / Math.max(1, ok)).toFixed(1)} per symbol)`);
