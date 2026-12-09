/**
 * Guards the move-study pipeline against source drift.
 *
 * `scripts/move-study/1-universe.mjs` PARSES src/data rather than importing it, because
 * the study is build-free and the TS module graph reaches `server-only`. That parse is
 * the one place the study can silently diverge from the app: a reformatted Set, a
 * renamed const, or one escape in a pattern and it comes back with a subset of the
 * universe while still looking like it worked.
 *
 * So the parse output is asserted against the real exports here. Skips when the study
 * has not been run (data/ is generated and gitignored) rather than failing the suite.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { buildScanUniverse, SCAN_EXCLUSIONS, ADDITIONAL_MEMBERS } from "@/data/index-tiers";
import { FOCUS_LIST } from "@/data/focus-list";
import { SUB_SECTOR_PARENT } from "@/lib/sector-rotation/sub-sector-constants";
import { SECTOR_UNIVERSE } from "@/data/sector-universe";

const FILE = path.resolve(__dirname, "data/universe.json");

type Parsed = {
  universe: string[];
  additional: string[];
  exclusions: string[];
  focus: string[];
  parents: Record<string, string>;
  sectors: { id: string; etf: string | null; stocks: string[] }[];
};

const parsed: Parsed | null = existsSync(FILE)
  ? (JSON.parse(readFileSync(FILE, "utf8")) as Parsed)
  : null;

describe.skipIf(!parsed)("move-study universe parse matches src/data", () => {
  it("reproduces buildScanUniverse() exactly", () => {
    const truth = [...buildScanUniverse()].sort();
    expect(parsed!.universe).toEqual(truth);
  });

  it("reproduces SCAN_EXCLUSIONS and ADDITIONAL_MEMBERS exactly", () => {
    expect([...parsed!.exclusions].sort()).toEqual([...SCAN_EXCLUSIONS].sort());
    expect([...parsed!.additional].sort()).toEqual([...ADDITIONAL_MEMBERS].sort());
  });

  it("reproduces FOCUS_LIST exactly", () => {
    expect([...parsed!.focus].sort()).toEqual([...FOCUS_LIST].sort());
  });

  it("reproduces SUB_SECTOR_PARENT exactly", () => {
    expect(parsed!.parents).toEqual(SUB_SECTOR_PARENT);
  });

  it("reproduces every sector basket's membership exactly", () => {
    expect(parsed!.sectors.map((s) => s.id)).toEqual(SECTOR_UNIVERSE.map((s) => s.id));
    for (const s of SECTOR_UNIVERSE) {
      const got = parsed!.sectors.find((p) => p.id === s.id);
      expect(got?.etf, s.id).toBe(s.etf);
      expect(got?.stocks, s.id).toEqual(s.stocks.map((x) => x.symbol));
    }
  });
});
