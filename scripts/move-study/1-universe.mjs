/**
 * Stage 1 — extract the scan universe and the sector/industry ETF map.
 *
 * Parsed out of src/data rather than imported: the TS module graph reaches
 * server-only and this pipeline is deliberately build-free. Same approach as
 * scripts/rotation-backtest/1-extract-universe.mjs. Fails loudly on an empty parse.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { DATA, ensureData } from "./lib.mjs";

const SRC = new URL("../../src/", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, SRC), "utf8").split(String.fromCharCode(13)).join("");

const idx = read("data/index-tiers.ts");
// Sliced by index rather than matched with a built regex: the Set bodies carry
// inline comments and the dynamic-pattern version was one escape away from
// silently parsing nothing.
const setBlock = (name) => {
  const at = idx.indexOf(`export const ${name}`);
  if (at < 0) return [];
  const open = idx.indexOf("new Set", at);
  const end = idx.indexOf("]);", open);
  if (open < 0 || end < 0) return [];
  return [...idx.slice(open, end).matchAll(/"([A-Z.\-]+)"/g)].map((x) => x[1]);
};
const sp500 = setBlock("SP500_MEMBERS");
const ndx = setBlock("NDX100_MEMBERS");
const additional = setBlock("ADDITIONAL_MEMBERS");
const exclusions = setBlock("SCAN_EXCLUSIONS");
const skip = setBlock("SCAN_SKIP");
if (!sp500.length || !ndx.length || !additional.length || !exclusions.length) {
  throw new Error("index-tiers.ts parse came back empty — format changed");
}

// buildScanUniverse(): SP500 + NDX100 + ADDITIONAL minus SCAN_EXCLUSIONS minus SCAN_SKIP
const universe = new Set([...sp500, ...ndx, ...additional]);
for (const t of exclusions) universe.delete(t);
for (const t of skip) universe.delete(t);

// Sector baskets, for relative-strength rungs and sector labelling.
const su = read("data/sector-universe.ts");
const starts = [];
const idRe = /\n {2}\{\n\s+id: "([^"]+)",/g;
let m;
while ((m = idRe.exec(su))) starts.push({ id: m[1], at: m.index });
const sectors = starts.map((s, i) => {
  const chunk = su.slice(s.at, i + 1 < starts.length ? starts[i + 1].at : su.length);
  const stocksBlock = /stocks: \[([\s\S]*?)\n {4}\]/.exec(chunk)?.[1] ?? "";
  return {
    id: s.id,
    displayName: /displayName: "([^"]+)"/.exec(chunk)?.[1] ?? s.id,
    etf: /etf: "([^"]+)"/.exec(chunk)?.[1] ?? null,
    category: /category: "([^"]+)"/.exec(chunk)?.[1] ?? null,
    stocks: [...stocksBlock.matchAll(/symbol: "([^"]+)"/g)].map((x) => x[1]),
  };
});
if (!sectors.length) throw new Error("sector-universe.ts parse came back empty");

// PRIMARY_SECTOR pins decide the canonical basket for a contested symbol.
const pinBlock = /PRIMARY_SECTOR[^=]*=\s*(?:new Map\(\[|\{)([\s\S]*?)(?:\]\)|\n\};)/.exec(su);
const pins = {};
if (pinBlock) for (const p of pinBlock[1].matchAll(/"?([A-Z.\-]+)"?\s*:\s*"([a-z0-9-]+)"/g)) pins[p[1]] = p[2];

// SUB_SECTOR_PARENT: industry basket -> root sector basket (the top-down cascade).
const ssp = read("lib/sector-rotation/sub-sector-constants.ts");
const parentBlock = /SUB_SECTOR_PARENT[^=]*=\s*\{([\s\S]*?)\n\}/.exec(ssp);
const parents = {};
// Keys and values are ETF tickers (KRE: "XLF"), not basket ids — an industry ETF
// mapped to its GICS root. Unquoted keys, so the pattern must allow that.
if (parentBlock) for (const p of parentBlock[1].matchAll(/"?([A-Z]{2,5})"?\s*:\s*"([A-Z]{2,5})"/g)) parents[p[1]] = p[2];
if (!Object.keys(parents).length) throw new Error("SUB_SECTOR_PARENT parse came back empty");

// Focus list, so the study can report the tradeable subset separately.
const fl = read("data/focus-list.ts");
const flBlock = /FOCUS_LIST[^=]*=\s*(?:new Set(?:<string>)?\(\[|\[)([\s\S]*?)(?:\]\)|\n\];)/.exec(fl);
const focus = flBlock ? [...flBlock[1].matchAll(/"([A-Z.\-]+)"/g)].map((x) => x[1]) : [];
if (!focus.length) throw new Error("focus-list.ts parse came back empty");

const etfs = [...new Set(sectors.map((s) => s.etf).filter(Boolean))];
ensureData();
writeFileSync(DATA("universe.json"), JSON.stringify({
  universe: [...universe].sort(), sp500, ndx, additional, exclusions, skip,
  sectors, pins, parents, focus, etfs,
}, null, 1));

console.log(`scan universe: ${universe.size}  (sp500 ${sp500.length} + ndx ${ndx.length} + additional ${additional.length} - excl ${exclusions.length} - skip ${skip.length})`);
console.log(`focus list: ${focus.length}   sector baskets: ${sectors.length}   ETFs: ${etfs.length}`);
console.log(`PRIMARY_SECTOR pins: ${Object.keys(pins).length}   SUB_SECTOR_PARENT entries: ${Object.keys(parents).length}`);
