/**
 * Print Tier-1 breadth for every stock-bearing basket, exactly as sector-rotation.ts
 * computes it: SCAN_EXCLUSIONS members drop out of the batch-quote fetch, a member needs
 * price > 0 and a non-null fiftyDayAverage to be resolvable, and breadth is
 * round(above / resolvable * 100) once >= BREADTH_MIN_CONSTITUENTS (5) resolve.
 *
 * Run before and after editing a `stocks` array and diff the two — a composition change
 * moves breadth even when the member count barely moves, which is the hazard CLAUDE.md
 * records for this file.
 *
 *   node scripts/verify-breadth.mjs > before.txt
 *   ...edit sector-universe.ts...
 *   node scripts/verify-breadth.mjs > after.txt && diff before.txt after.txt
 */
import fs from "node:fs";

const MIN_CONSTITUENTS = 5;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

function readBaskets() {
  const src = fs.readFileSync("src/data/sector-universe.ts", "utf8");
  const start = src.indexOf("export const SECTOR_UNIVERSE");
  const end = src.indexOf("export const PRIMARY_SECTOR");
  const body = src.slice(start, end === -1 ? undefined : end);
  const marks = [...body.matchAll(/^\s{4}id:\s*"([^"]+)",\s*$/gm)].map((m) => ({ id: m[1], at: m.index }));
  return marks.map((mk, i) => {
    const block = body.slice(mk.at, i + 1 < marks.length ? marks[i + 1].at : body.length);
    return {
      id: mk.id,
      etf: block.match(/etf:\s*"([^"]*)"/)?.[1] ?? "?",
      stocks: [...block.matchAll(/symbol:\s*"([^"]+)"/g)].map((s) => s[1]),
    };
  });
}

function readExclusions() {
  const src = fs.readFileSync("src/data/index-tiers.ts", "utf8");
  const i = src.indexOf("export const SCAN_EXCLUSIONS");
  return new Set([...src.slice(i, src.indexOf("]);", i)).matchAll(/"([A-Z.\-]+)"/g)].map((m) => m[1]));
}

let auth = null;
async function getCrumb(force = false) {
  if (auth && !force) return auth;
  const cookieRes = await fetch("https://fc.yahoo.com", { headers: { "User-Agent": UA }, redirect: "manual" });
  const cookie = (cookieRes.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0].trim()).join("; ");
  if (!cookie) throw new Error("could not obtain a Yahoo cookie");
  const crumbRes = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", { headers: { "User-Agent": UA, Cookie: cookie } });
  const crumb = (await crumbRes.text()).trim();
  if (!crumbRes.ok || !crumb || crumb.includes("error")) throw new Error(`could not obtain a Yahoo crumb (HTTP ${crumbRes.status})`);
  auth = { crumb, cookie };
  return auth;
}

/** Dotted share classes must go out dashed — toYahooSymbol() in yahoo-utils.ts. */
const toYahoo = (s) => s.replace(/\./g, "-");

async function fetchQuotes(symbols) {
  const out = new Map();
  for (let i = 0; i < symbols.length; i += 50) {
    const chunk = symbols.slice(i, i + 50);
    const a = await getCrumb();
    const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${chunk.map(toYahoo).join(",")}&crumb=${encodeURIComponent(a.crumb)}`;
    let res = await fetch(url, { headers: { "User-Agent": UA, Cookie: a.cookie } });
    if (res.status === 401) {
      const r2 = await getCrumb(true);
      res = await fetch(`https://query1.finance.yahoo.com/v7/finance/quote?symbols=${chunk.map(toYahoo).join(",")}&crumb=${encodeURIComponent(r2.crumb)}`, { headers: { "User-Agent": UA, Cookie: r2.cookie } });
    }
    const j = await res.json();
    for (const q of j?.quoteResponse?.result ?? []) {
      out.set(String(q.symbol).replace(/-/g, "."), { price: q.regularMarketPrice ?? 0, sma50: q.fiftyDayAverage ?? null });
    }
    process.stderr.write(`  quoted ${Math.min(i + 50, symbols.length)}/${symbols.length}\r`);
    await new Promise((r) => setTimeout(r, 200));
  }
  process.stderr.write("\n");
  return out;
}

const baskets = readBaskets().filter((b) => b.stocks.length > 0);
const excluded = readExclusions();
const all = [...new Set(baskets.flatMap((b) => b.stocks))].filter((s) => !excluded.has(s)).sort();
console.error(`${baskets.length} stock-bearing baskets · ${all.length} symbols after SCAN_EXCLUSIONS`);
const quotes = await fetchQuotes(all);

console.log("ETF     BASKET                    LISTED  EXCL  NOQUOTE  RESOLVABLE  ABOVE  BREADTH  TIER");
for (const b of baskets) {
  const excl = b.stocks.filter((s) => excluded.has(s)).length;
  const eligible = b.stocks.filter((s) => !excluded.has(s));
  const noQuote = eligible.filter((s) => {
    const q = quotes.get(s);
    return !(q != null && q.price > 0 && q.sma50 != null && q.sma50 > 0);
  });
  const resolvable = eligible.map((s) => quotes.get(s)).filter((q) => q != null && q.price > 0 && q.sma50 != null && q.sma50 > 0);
  const above = resolvable.filter((q) => q.price > q.sma50).length;
  const ok = resolvable.length >= MIN_CONSTITUENTS;
  const pct = ok ? `${Math.round((above / resolvable.length) * 100)}%` : "null";
  console.log(
    `${b.etf.padEnd(8)}${b.id.padEnd(26)}${String(b.stocks.length).padStart(6)}${String(excl).padStart(6)}` +
      `${String(noQuote.length).padStart(9)}${String(resolvable.length).padStart(12)}${String(above).padStart(7)}${pct.padStart(9)}  ${ok ? "1" : "2/3 fallback"}` +
      (noQuote.length ? `   unquoted: ${noQuote.join(" ")}` : ""),
  );
}
