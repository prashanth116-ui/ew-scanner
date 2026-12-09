/**
 * Stage 4 — cache historical earnings dates for the universe.
 *
 * This is the study's most important control, not a nice-to-have. 66 of the 110
 * discovery-window moves start between 2026-07-15 and 2026-07-31 — Q2 reporting
 * season. If a move is an earnings reaction then no chart precursor can predict
 * it: the only thing that "precedes" it is a date on a calendar, which the
 * scanners cannot read and which is public information anyway. Every pattern
 * claim in this study therefore has to be split earnings / non-earnings, or it is
 * just rediscovering the reporting calendar.
 *
 * Finnhub free tier is 60 calls/minute, so this paces itself and takes ~9 minutes
 * for 484 symbols. Cached per symbol; re-runs are free.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { DATA } from "./lib.mjs";

const DIR = new URL("./data/earnings/", import.meta.url);
mkdirSync(DIR, { recursive: true });

const key = readFileSync(new URL("../../.env.local", import.meta.url), "utf8")
  .split(/\r?\n/).find((l) => l.startsWith("FINNHUB_API_KEY="))?.slice("FINNHUB_API_KEY=".length).trim();
if (!key) throw new Error("FINNHUB_API_KEY missing from .env.local");

const { universe } = JSON.parse(readFileSync(DATA("universe.json"), "utf8"));
const FROM = "2024-08-01", TO = "2026-10-15";
const safe = (s) => s.replace(/[^A-Za-z0-9]/g, "_");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ok = 0, cached = 0, failed = 0;
for (let i = 0; i < universe.length; i++) {
  const sym = universe[i];
  const f = new URL(`${safe(sym)}.json`, DIR);
  if (existsSync(f)) { cached++; continue; }
  try {
    // Yahoo wants the dashed form; Finnhub wants the dotted form for share classes.
    const r = await fetch(`https://finnhub.io/api/v1/calendar/earnings?symbol=${encodeURIComponent(sym)}&from=${FROM}&to=${TO}&token=${key}`);
    if (!r.ok) { failed++; console.log(`  ${sym} http ${r.status}`); await sleep(1100); continue; }
    const j = await r.json();
    const dates = (j?.earningsCalendar ?? []).map((e) => e.date).filter(Boolean).sort();
    writeFileSync(f, JSON.stringify({ sym, dates }));
    ok++;
  } catch (e) { failed++; console.log(`  ${sym} ${e.message}`); }
  if (i % 50 === 0) console.log(`  ${i}/${universe.length}  ok=${ok} cached=${cached} failed=${failed}`);
  await sleep(1100);   // ~55/min, under the 60/min free-tier ceiling
}
console.log(`done: ok=${ok} cached=${cached} failed=${failed}`);
