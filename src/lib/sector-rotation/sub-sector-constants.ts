/** Sub-sector → parent GICS mapping, divergence context, and divergence scoring. */

import type { SectorRotationScore, RRGQuadrant } from "./types";
import { SUB_SECTOR } from "./config";

/**
 * Which GICS sector each industry basket belongs to.
 *
 * Complete by construction: every equity basket is either a key here or a value here,
 * never both and never neither. `industry-chain.test.ts` asserts that, so a new basket
 * added to SECTOR_UNIVERSE without a parent fails the build rather than silently
 * becoming a root sector of its own.
 *
 * ⚠️ `category` in SECTOR_UNIVERSE does NOT decide this. SMH, IGV and XBI are filed
 * there as `gics_sector` for historical reasons and are industries — they have parents.
 * The 11 roots are exactly the baskets absent from this map.
 */
export const SUB_SECTOR_PARENT: Record<string, string> = {
  KRE: "XLF",   // Regional Banks → Financials
  XHB: "XLY",   // Homebuilders → Consumer Discretionary
  IYT: "XLI",   // Transports → Industrials
  XRT: "XLY",   // Retail → Consumer Discretionary
  ITA: "XLI",   // Aerospace & Defense → Industrials
  ARKX: "XLI",  // Space & Defense Innovation → Industrials
  UFO: "XLI",   // Space → Industrials
  AIQ: "XLK",   // AI & Robotics → Technology
  SMH: "XLK",   // Semiconductors → Technology
  IGV: "XLK",   // Software & Cloud → Technology
  XBI: "XLV",   // Biotech → Health Care
  DRAM: "XLK",  // Memory → Technology
  EUV: "XLK",   // Lithography & Photonics → Technology
  CIBR: "XLK",  // Cybersecurity → Technology
  BOTZ: "XLK",  // Robotics → Technology
  QTUM: "XLK",  // Quantum → Technology
  WGMI: "XLF",  // HPC & Bitcoin Miners → Financials
  DTCR: "XLRE", // Data Centers → Real Estate
  NLR: "XLE",   // Nuclear → Energy
};

/**
 * The GICS sectors — the baskets nothing is a child of.
 *
 * Derived, not declared, so it cannot disagree with SUB_SECTOR_PARENT.
 */
export function isRootSectorEtf(etf: string): boolean {
  return SUB_SECTOR_PARENT[etf] === undefined;
}

/** The root GICS sector an industry rolls up to — or the ETF itself when it IS a root. */
export function rootSectorEtf(etf: string): string {
  return SUB_SECTOR_PARENT[etf] ?? etf;
}

/** Short-form divergence context for each sub-sector ETF. */
export const SUB_SECTOR_CONTEXT: Record<string, string> = {
  KRE: "credit conditions tightening/loosening before big banks react",
  XHB: "housing and rate-sensitive spending leading/lagging consumer discretionary",
  XRT: "consumer spending accelerating/decelerating before broad retail moves",
  IYT: "freight and transport demand signaling expansion or contraction",
  ITA: "defense/aerospace spending outpacing/trailing broad industrials",
  ARKX: "space and defense tech innovation gaining/losing momentum vs traditional industrials",
  UFO: "space industry (launch, satellite, orbital) leading/lagging broad industrials",
  AIQ: "AI outperforming/underperforming broad tech",
  SMH: "semiconductor cycle leading/lagging broad tech spending",
  IGV: "software and cloud demand outpacing/trailing broad technology",
  XBI: "biotech risk appetite leading/lagging broad health care",
  DRAM: "the memory pricing cycle leading/lagging broad technology",
  EUV: "lithography and advanced-optics capex leading/lagging broad technology",
  CIBR: "security budgets holding up or being cut before broad software reacts",
  BOTZ: "automation capex accelerating/decelerating vs broad technology",
  QTUM: "speculative compute appetite leading/lagging broad technology",
  WGMI: "crypto-linked and HPC balance sheets leading/lagging broad financials",
  DTCR: "datacenter buildout demand leading/lagging broad real estate",
  NLR: "nuclear and uranium capex leading/lagging broad energy",
};

/** Long-form context for sub-sector cards (derived from parent + short context). */
export function subSectorCardContext(etf: string): string | null {
  const parent = SUB_SECTOR_PARENT[etf];
  const ctx = SUB_SECTOR_CONTEXT[etf];
  if (!parent || !ctx) return null;
  return `vs ${parent} \u2014 tells you if ${ctx}`;
}

/** Tooltip text for divergence indicator in tier tables. */
export function subSectorDivergenceTooltip(etf: string): string {
  const parent = SUB_SECTOR_PARENT[etf];
  const ctx = SUB_SECTOR_CONTEXT[etf];
  if (!parent || !ctx) return "Sub-sector diverging from parent";
  return `${etf} vs ${parent} divergence \u2014 ${ctx}`;
}

// ── Sub-sector divergence scoring ──

const QUADRANT_RANK: Record<RRGQuadrant, number> = {
  LEADING: 4,
  IMPROVING: 3,
  WEAKENING: 2,
  LAGGING: 1,
};

export interface SubSectorDivergence {
  subEtf: string;
  subName: string;
  parentEtf: string;
  parentName: string;
  scoreDelta: number;       // sub.compositeScore - parent.compositeScore
  quadrantDelta: number;    // rank difference (positive = sub leading)
  subQuadrant: RRGQuadrant;
  parentQuadrant: RRGQuadrant;
  signal: "leading" | "lagging" | "aligned";
  context: string;
}

/**
 * Compute divergence between each sub-sector and its parent GICS sector.
 * Positive scoreDelta = sub-sector outperforming parent = early rotation signal.
 */
export function computeSubSectorDivergences(
  subSectors: SectorRotationScore[],
  gicsSectors: SectorRotationScore[],
): SubSectorDivergence[] {
  const parentMap = new Map<string, SectorRotationScore>();
  for (const s of gicsSectors) parentMap.set(s.etf, s);

  const divergences: SubSectorDivergence[] = [];

  for (const sub of subSectors) {
    const parentEtf = SUB_SECTOR_PARENT[sub.etf];
    if (!parentEtf) continue;
    const parent = parentMap.get(parentEtf);
    if (!parent) continue;

    const scoreDelta = sub.compositeScore - parent.compositeScore;
    const quadrantDelta = QUADRANT_RANK[sub.quadrant] - QUADRANT_RANK[parent.quadrant];

    let signal: "leading" | "lagging" | "aligned";
    if (quadrantDelta > 0 || (quadrantDelta === 0 && scoreDelta > SUB_SECTOR.DIVERGENCE_THRESHOLD)) {
      signal = "leading";
    } else if (quadrantDelta < 0 || (quadrantDelta === 0 && scoreDelta < -SUB_SECTOR.DIVERGENCE_THRESHOLD)) {
      signal = "lagging";
    } else {
      signal = "aligned";
    }

    const ctx = SUB_SECTOR_CONTEXT[sub.etf] ?? "";

    divergences.push({
      subEtf: sub.etf,
      subName: sub.sector,
      parentEtf,
      parentName: parent.sector,
      scoreDelta,
      quadrantDelta,
      subQuadrant: sub.quadrant,
      parentQuadrant: parent.quadrant,
      signal,
      context: ctx,
    });
  }

  // Sort by absolute divergence magnitude (strongest signal first)
  divergences.sort((a, b) => Math.abs(b.scoreDelta) - Math.abs(a.scoreDelta));

  return divergences;
}
