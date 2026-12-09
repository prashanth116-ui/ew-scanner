/**
 * Sector → industry → stock hierarchy.
 *
 * The top-down screen needs three rungs per name, and the sector universe only
 * half-supplies them. It is a FLAT list of 39 baskets: `getSectorForSymbol()` answers
 * "which ONE basket owns this symbol", which is the right answer for a `sector` column
 * and the wrong answer for a cascade — it collapses the two levels the screen has to
 * compare. NVDA resolves to SMH and loses XLK; AAPL resolves to XLK and loses IGV.
 *
 * So the industry is read from BASKET MEMBERSHIP and the sector from
 * SUB_SECTOR_PARENT, and `PRIMARY_SECTOR` is demoted to what it is actually good at
 * here: breaking ties between two industries that both list the symbol.
 *
 * ⚠️ Not every stock has an industry, and that is reported rather than papered over.
 * 8 of the 19 industry baskets are ETF-only (`stocks: []` — DRAM, EUV, CIBR, WGMI,
 * DTCR, BOTZ, NLR, QTUM), so no symbol can reach them through membership; a name whose
 * only baskets are root sectors gets `industryEtf: null` and cannot clear rung 2. That
 * is a coverage limit of the basket lists, not a verdict on the stock, and
 * `TopDownCandidate.failedAt` says so with NO_INDUSTRY instead of a silent drop.
 */

import { SECTOR_UNIVERSE, PRIMARY_SECTOR, type SectorDefinition } from "@/data/sector-universe";
import { SUB_SECTOR_PARENT, rootSectorEtf } from "@/lib/sector-rotation/sub-sector-constants";

export interface IndustryChain {
  symbol: string;
  /** Narrowest basket listing this symbol that rolls up to a sector. Null when none does. */
  industryEtf: string | null;
  industryName: string | null;
  /** The GICS root. Present whenever the symbol is in any equity basket at all. */
  sectorEtf: string | null;
  sectorName: string | null;
}

const _byEtf = new Map<string, SectorDefinition>();
const _byId = new Map<string, SectorDefinition>();
for (const b of SECTOR_UNIVERSE) {
  _byEtf.set(b.etf, b);
  _byId.set(b.id, b);
}

/** Baskets that roll up to a sector AND list members, so a stock can be graded against them. */
const _screenableIndustries = SECTOR_UNIVERSE.filter(
  (b) => SUB_SECTOR_PARENT[b.etf] !== undefined && b.stocks.length > 0,
);

/** Baskets nothing is a child of — the 11 GICS sectors. */
const _rootSectors = SECTOR_UNIVERSE.filter(
  (b) => SUB_SECTOR_PARENT[b.etf] === undefined && (b.category === "gics_sector" || b.category === "sub_sector"),
);

const _chains = new Map<string, IndustryChain>();

{
  // symbol → every basket listing it, in SECTOR_UNIVERSE order
  const listings = new Map<string, SectorDefinition[]>();
  for (const b of SECTOR_UNIVERSE) {
    for (const st of b.stocks) {
      const arr = listings.get(st.symbol);
      if (arr) arr.push(b);
      else listings.set(st.symbol, [b]);
    }
  }

  for (const [symbol, baskets] of listings) {
    const pinnedId = PRIMARY_SECTOR[symbol];

    // THE SECTOR COMES FROM ONE PLACE: the canonical basket, resolved exactly as
    // `getSectorETFForSymbol()` resolves it, rolled up to its root. Deriving it from
    // membership instead would let this screen report a different sector for a ticker than
    // the `sector` column on every scanner row — CEG is listed in AIQ and pinned to
    // utilities, and reading membership graded it Technology while the rest of the app
    // called it Utilities. A screen that quietly disagrees with the pin is worse than one
    // that admits it has no industry.
    // The pin is only honoured when the pinned basket actually lists the symbol, which is
    // the same condition `_symbolToSector` applies — otherwise first-listing wins.
    const pinned = baskets.find((b) => b.id === pinnedId);
    const canonical = pinned ?? baskets[0];
    const sectorEtf = rootSectorEtf(canonical.etf);

    // An industry must sit UNDER that sector. A basket listing the symbol from a different
    // sector is a thematic overlap, not its industry.
    const candidates = baskets.filter((b) => SUB_SECTOR_PARENT[b.etf] === sectorEtf);

    // The pin first when the pin is itself an industry; otherwise the narrowest candidate,
    // since a 3-name basket is a more specific read than a 56-name one. Alphabetical by
    // ETF only to keep the choice deterministic when member counts tie.
    const industry: SectorDefinition | null =
      candidates.find((b) => b.id === pinnedId) ??
      [...candidates].sort(
        (a, b) => a.stocks.length - b.stocks.length || a.etf.localeCompare(b.etf),
      )[0] ??
      null;

    const sector = _byEtf.get(sectorEtf);

    _chains.set(symbol, {
      symbol,
      industryEtf: industry?.etf ?? null,
      industryName: industry?.displayName ?? null,
      sectorEtf: sector?.etf ?? null,
      sectorName: sector?.displayName ?? null,
    });
  }
}

export function chainFor(symbol: string): IndustryChain {
  return (
    _chains.get(symbol) ?? {
      symbol,
      industryEtf: null,
      industryName: null,
      sectorEtf: null,
      sectorName: null,
    }
  );
}

/** Industry baskets with members — the only ones a stock can be screened against. */
export function screenableIndustries(): SectorDefinition[] {
  return [..._screenableIndustries];
}

/** The 11 GICS sector baskets. */
export function rootSectors(): SectorDefinition[] {
  return [..._rootSectors];
}

/** Every symbol with a full sector + industry chain. */
export function chainedSymbols(): string[] {
  return [..._chains.values()]
    .filter((c) => c.industryEtf !== null && c.sectorEtf !== null)
    .map((c) => c.symbol)
    .sort();
}

/**
 * Baskets that roll up to a sector but can never contribute a stock, because they list
 * none. Surfaced so the coverage gap is visible in the API response rather than inferred
 * from a short result.
 */
export function industriesWithoutMembers(): string[] {
  return SECTOR_UNIVERSE.filter(
    (b) => SUB_SECTOR_PARENT[b.etf] !== undefined && b.stocks.length === 0,
  )
    .map((b) => b.etf)
    .sort();
}
