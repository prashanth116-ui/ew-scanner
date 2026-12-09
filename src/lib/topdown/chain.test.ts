import { describe, it, expect } from "vitest";
import { SECTOR_UNIVERSE, getAllSectorSymbols, getSectorETFForSymbol } from "@/data/sector-universe";
import { SUB_SECTOR_PARENT, rootSectorEtf, isRootSectorEtf } from "@/lib/sector-rotation/sub-sector-constants";
import { chainFor, screenableIndustries, rootSectors, chainedSymbols } from "./chain";

const EQUITY = SECTOR_UNIVERSE.filter(
  (b) => b.category === "gics_sector" || b.category === "sub_sector",
);

describe("industry hierarchy", () => {
  /**
   * The failure this guards is a new basket added to SECTOR_UNIVERSE with no parent. It
   * would silently become a root "sector" of its own and every member would be compared
   * against it at rung 1 as though it were XLK — passing the cascade on a comparison that
   * means nothing.
   */
  it("every equity basket is either a root sector or has a parent that is one", () => {
    const orphans: string[] = [];
    for (const b of EQUITY) {
      const parent = SUB_SECTOR_PARENT[b.etf];
      if (parent === undefined) continue;
      if (!isRootSectorEtf(parent)) orphans.push(`${b.etf} -> ${parent}`);
    }
    expect(orphans).toEqual([]);
  });

  it("the hierarchy is exactly two levels deep", () => {
    for (const b of EQUITY) {
      expect(rootSectorEtf(rootSectorEtf(b.etf))).toBe(rootSectorEtf(b.etf));
    }
  });

  it("has 11 root sectors and they are the GICS sectors", () => {
    expect(rootSectors().map((s) => s.etf).sort()).toEqual(
      ["XLB", "XLC", "XLE", "XLF", "XLI", "XLP", "XLRE", "XLU", "XLV", "XLY", "XLK"].sort(),
    );
  });

  /**
   * SMH, IGV and XBI are filed as `gics_sector` in SECTOR_UNIVERSE and are industries.
   * Reading `category` instead of the parent map is the mistake this pins down.
   */
  it("treats SMH, IGV and XBI as industries despite their gics_sector category", () => {
    for (const etf of ["SMH", "IGV", "XBI"]) {
      expect(isRootSectorEtf(etf), etf).toBe(false);
    }
    expect(rootSectorEtf("SMH")).toBe("XLK");
    expect(rootSectorEtf("IGV")).toBe("XLK");
    expect(rootSectorEtf("XBI")).toBe("XLV");
  });
});

describe("chainFor", () => {
  it("prefers the narrow basket over the pinned root sector", () => {
    // CSCO is pinned to `technology` (XLK) and listed in AIQ. The pin is the right answer
    // for a `sector` column and the wrong one for a cascade, which needs both rungs.
    const csco = chainFor("CSCO");
    expect(csco.sectorEtf).toBe("XLK");
    expect(csco.industryEtf).not.toBeNull();
    expect(isRootSectorEtf(csco.industryEtf as string)).toBe(false);
  });

  it("uses the pin to break ties between two industries", () => {
    // ORCL is listed in IGV, XLK and AIQ; the pin says software-cloud.
    expect(chainFor("ORCL")).toMatchObject({ industryEtf: "IGV", sectorEtf: "XLK" });
    // NVDA is listed in SMH, XLK and AIQ; the pin says semiconductors.
    expect(chainFor("NVDA")).toMatchObject({ industryEtf: "SMH", sectorEtf: "XLK" });
  });

  it("resolves an industry-only member to the industry's parent sector", () => {
    // ASTS is in UFO and no root basket. The sector comes from the parent map, not
    // from XLI's member list.
    expect(chainFor("ASTS")).toMatchObject({ industryEtf: "UFO", sectorEtf: "XLI" });
  });

  it("reports a null industry rather than inventing one", () => {
    // CEG is pinned to utilities and sits in no basket that rolls up to a sector, so
    // rung 2 is unanswerable for it. That must surface as null, not as a pass.
    const ceg = chainFor("CEG");
    expect(ceg.sectorEtf).toBe("XLU");
    expect(ceg.industryEtf).toBeNull();
  });

  it("has no industry for the hardware mega-caps, because no hardware basket exists", () => {
    // AAPL is Technology Hardware, Storage & Peripherals and was listed in IGV until
    // 2026-09-24, which graded Apple's relative strength against a software index at rungs
    // 2 and 3. Removing it is correct and leaves it unscreenable: the universe has no
    // Technology Hardware or Communications Equipment basket. NO_INDUSTRY is the honest
    // answer, and the coverage gap is reported in `diagnostics`, not papered over.
    expect(chainFor("AAPL")).toMatchObject({ sectorEtf: "XLK", industryEtf: null });
  });

  it("returns an all-null chain for an unknown symbol", () => {
    expect(chainFor("NOT_A_TICKER")).toEqual({
      symbol: "NOT_A_TICKER",
      industryEtf: null,
      industryName: null,
      sectorEtf: null,
      sectorName: null,
    });
  });

  it("assigns each symbol to exactly one industry", () => {
    // The screen relies on this to avoid putting a multi-listed name on the board twice
    // with two different rung-3 answers.
    for (const sym of chainedSymbols()) {
      const etf = chainFor(sym).industryEtf;
      expect(typeof etf).toBe("string");
      expect(rootSectorEtf(etf as string)).toBe(chainFor(sym).sectorEtf);
    }
  });

  /**
   * The invariant the CEG case produced. `getSectorForSymbol()` drives the `sector` column
   * on every scanner row; if this screen resolved a different sector for the same ticker,
   * two pages would label one name two ways with nothing saying which is which.
   */
  it("never disagrees with the app's canonical sector", () => {
    const mismatches: string[] = [];
    for (const sym of getAllSectorSymbols()) {
      const chainSector = chainFor(sym).sectorEtf;
      const canonical = getSectorETFForSymbol(sym);
      if (canonical === null) continue;
      if (chainSector !== rootSectorEtf(canonical)) {
        mismatches.push(`${sym}: chain=${chainSector} canonical=${canonical}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("only offers industries that list members as screenable", () => {
    for (const b of screenableIndustries()) {
      expect(b.stocks.length).toBeGreaterThan(0);
      expect(isRootSectorEtf(b.etf)).toBe(false);
    }
  });
});
