/**
 * Stage 5 — point-in-time precursor features for every labelled bar.
 *
 * Hosted in a vitest file, and that is the load-bearing design decision. The
 * scanners' primitives (`calcAbsorption`, `calcPocketPivots`, `analyzeMarketStructure`,
 * `runICTEngine`, `countWaves` …) are all pure functions over OHLCV arrays, but they
 * live behind `import "server-only"`, which only the vitest alias stubs out. Running
 * here means the study calls the SHIPPED engines rather than a re-derivation of them,
 * so it cannot drift from what the site actually computes — the failure mode
 * scripts/rotation-backtest/README.md warns about in its own re-derived stages.
 *
 * Every function reads the TAIL of the arrays it is given, so evaluating bar i is
 * `fn(arr.slice(0, i + 1))` — point-in-time by construction, no lookahead available
 * even by accident.
 *
 * Skipped unless MOVE_STUDY=1, so `npm test` stays fast:
 *
 *     MOVE_STUDY=1 npx vitest run scripts/move-study/5-features.test.ts
 *     MOVE_STUDY=1 MOVE_STUDY_LIMIT=20 npx vitest run ...   # smoke test
 *
 * Output: data/features.ndjson (one JSON object per labelled bar)
 */
import { describe, it, expect } from "vitest";
import { readFileSync, writeFileSync, existsSync, createWriteStream } from "node:fs";
import path from "node:path";

import {
  calcSMA, calcATRArray, calcRSI, calcNdReturn, calcVolumeSurge, calcVolatilitySqueeze,
  calcMoneyFlowPersistence, calcRvolTrajectory, calcAbsorption, calcCloseLocation,
  calcPocketPivots, calcStructuralSpring, calcRangeAsymmetry, calcOverheadSupply,
  calcEmaConvergence,
} from "@/lib/prerun/data";
import { analyzeMarketStructure, computeTriggerLevel } from "@/lib/prerun/market-structure";
import { runICTEngine, readStructuralBias } from "@/lib/ict/engine";
import { countWaves } from "@/lib/ew-wave/wave-counter";

const RUN = !!process.env.MOVE_STUDY;
const LIMIT = process.env.MOVE_STUDY_LIMIT ? Number(process.env.MOVE_STUDY_LIMIT) : 0;
const DIR = path.resolve(__dirname, "data");
const safe = (s: string) => s.replace(/[^A-Za-z0-9]/g, "_");
const barsPath = (s: string) => path.join(DIR, "bars", `${safe(s)}.json`);

type Bars = { t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[] };
type Row = { sym: string; date: string; i: number; label: string; price: number; atrPct: number; dollarVol20: number };

const iso = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);
const loadBars = (s: string): Bars | null =>
  existsSync(barsPath(s)) ? (JSON.parse(readFileSync(barsPath(s), "utf8")) as Bars) : null;

/** Weekly aggregation for the 52-week overhead-supply read. */
function toWeekly(b: Bars) {
  const h: number[] = [], l: number[] = [], v: number[] = [], c: number[] = [], o: number[] = [], t: number[] = [];
  let curWeek = "";
  for (let i = 0; i < b.c.length; i++) {
    const d = new Date(b.t[i] * 1000);
    // ISO week key: year + week number is overkill; the Thursday of each week is unique enough.
    const wk = `${d.getUTCFullYear()}-${Math.floor((d.getTime() / 86400000 + 4) / 7)}`;
    if (wk !== curWeek) {
      curWeek = wk;
      h.push(b.h[i]); l.push(b.l[i]); v.push(b.v[i]); c.push(b.c[i]); o.push(b.o[i]); t.push(b.t[i]);
    } else {
      const k = h.length - 1;
      h[k] = Math.max(h[k], b.h[i]);
      l[k] = Math.min(l[k], b.l[i]);
      v[k] += b.v[i];
      c[k] = b.c[i];
      t[k] = b.t[i];
    }
  }
  return { o, h, l, c, v, t };
}

describe.skipIf(!RUN)("move-study feature export", () => {
  it("computes point-in-time features for every labelled bar", async () => {
    const uni = JSON.parse(readFileSync(path.join(DIR, "universe.json"), "utf8")) as {
      universe: string[]; focus: string[]; sectors: { id: string; displayName: string; etf: string | null; stocks: string[] }[];
      pins: Record<string, string>; parents: Record<string, string>;
    };
    const allRows = JSON.parse(readFileSync(path.join(DIR, "bars-labelled.json"), "utf8")) as Row[];
    const focusSet = new Set(uni.focus);

    // ── ETF series, indexed by date, for the relative-strength rungs ──
    const etfClose = new Map<string, Map<string, number>>();
    const etfIdx = new Map<string, Map<string, number>>();
    const etfBars = new Map<string, Bars>();
    for (const sym of ["SPY", "QQQ", ...new Set(uni.sectors.map((s) => s.etf).filter(Boolean) as string[])]) {
      const b = loadBars(sym);
      if (!b) continue;
      etfBars.set(sym, b);
      const cm = new Map<string, number>(), im = new Map<string, number>();
      for (let i = 0; i < b.c.length; i++) { cm.set(iso(b.t[i]), b.c[i]); im.set(iso(b.t[i]), i); }
      etfClose.set(sym, cm); etfIdx.set(sym, im);
    }
    expect(etfClose.has("SPY")).toBe(true);

    // ── industry / sector chain, per the top-down cascade rules ──
    // An industry basket is one that appears as a SUB_SECTOR_PARENT key; a root sector
    // basket is one that does not. Membership decides the industry, and the industry
    // must roll up to the symbol's canonical root or it is a thematic overlap.
    const industryOf = new Map<string, string>(), rootOf = new Map<string, string>();
    for (const sym of uni.universe) {
      const listed = uni.sectors.filter((s) => s.etf && s.stocks.includes(sym));
      const roots = listed.filter((s) => uni.parents[s.etf as string] === undefined);
      const inds = listed.filter((s) => uni.parents[s.etf as string] !== undefined);
      // Canonical root: the PRIMARY_SECTOR pin when there is one, else the first root
      // basket listing the name, else the parent of an industry that lists it.
      const pinned = uni.pins[sym];
      const root = roots.find((r) => r.id === pinned)?.etf
        ?? roots[0]?.etf
        ?? (inds[0]?.etf ? uni.parents[inds[0].etf as string] : undefined);
      if (root) rootOf.set(sym, root);
      // An industry must roll up to that root, or it is a thematic overlap rather than
      // the name's industry — the CEG-in-AIQ case. No match means rung 2 is unreachable,
      // which is a coverage gap to report, not a verdict.
      const ind = inds.find((x) => uni.parents[x.etf as string] === root);
      if (ind?.etf) industryOf.set(sym, ind.etf);
    }

    // ── sector breadth per (basket, date): % of listed members above their 50d SMA ──
    const sma50By = new Map<string, Map<string, number>>();   // sym -> date -> sma50
    const closeBy = new Map<string, Map<string, number>>();
    for (const sym of uni.universe) {
      const b = loadBars(sym);
      if (!b) continue;
      const s = new Map<string, number>(), c = new Map<string, number>();
      let sum = 0;
      for (let i = 0; i < b.c.length; i++) {
        sum += b.c[i];
        if (i >= 50) sum -= b.c[i - 50];
        if (i >= 49) s.set(iso(b.t[i]), sum / 50);
        c.set(iso(b.t[i]), b.c[i]);
      }
      sma50By.set(sym, s); closeBy.set(sym, c);
    }
    const breadthBy = new Map<string, Map<string, number>>();  // etf -> date -> pct
    for (const sec of uni.sectors) {
      if (!sec.etf || sec.stocks.length < 5) continue;
      const m = new Map<string, number>();
      const dates = etfClose.get(sec.etf) ? [...etfClose.get(sec.etf)!.keys()] : [];
      for (const d of dates) {
        let above = 0, n = 0;
        for (const s of sec.stocks) {
          const sm = sma50By.get(s)?.get(d), cl = closeBy.get(s)?.get(d);
          if (sm == null || cl == null) continue;
          n++; if (cl > sm) above++;
        }
        if (n >= 5) m.set(d, (100 * above) / n);
      }
      breadthBy.set(sec.etf, m);
    }

    // ── main pass ──
    const bySym = new Map<string, Row[]>();
    for (const r of allRows) {
      if (r.label === "in-move") continue;   // mid-move bars are not "no move coming"
      if (!bySym.has(r.sym)) bySym.set(r.sym, []);
      bySym.get(r.sym)!.push(r);
    }
    const syms = [...bySym.keys()].sort().slice(0, LIMIT || undefined);

    const out = createWriteStream(path.join(DIR, "features.ndjson"));
    let written = 0;
    const t0 = Date.now();

    for (const sym of syms) {
      const b = loadBars(sym);
      if (!b) continue;
      const wk = toWeekly(b);
      const wkDateIdx = wk.t.map((x) => iso(x));
      const atr20 = calcATRArray(b.h, b.l, b.c, 20);
      const industryEtf = industryOf.get(sym) ?? null;
      const rootEtf = rootOf.get(sym) ?? null;

      // Relative-strength line vs SPY, by date, plus its own 20d SMA.
      const spyC = etfClose.get("SPY")!;
      const rsLine: number[] = [], rsDates: string[] = [];
      for (let i = 0; i < b.c.length; i++) {
        const d = iso(b.t[i]);
        const s = spyC.get(d);
        rsLine.push(s ? b.c[i] / s : NaN);
        rsDates.push(d);
      }
      const rsSma20: (number | null)[] = rsLine.map((_, i) => {
        if (i < 19) return null;
        let s = 0, n = 0;
        for (let k = i - 19; k <= i; k++) if (!Number.isNaN(rsLine[k])) { s += rsLine[k]; n++; }
        return n >= 15 ? s / n : null;
      });

      for (const row of bySym.get(sym)!) {
        const i = row.i;
        if (i < 60) continue;
        const end = i;                       // features are as of the CLOSE of bar i-1...
        const hi = b.h.slice(0, end), lo = b.l.slice(0, end), cl = b.c.slice(0, end);
        const op = b.o.slice(0, end), vo = b.v.slice(0, end), ts = b.t.slice(0, end);
        const px = cl[cl.length - 1];
        const a = atr20[end - 1];
        if (!a || a <= 0) continue;

        const sma50 = calcSMA(cl.slice(-50), 50);
        const sma200 = cl.length >= 200 ? calcSMA(cl.slice(-200), 200) : null;
        const sq = calcVolatilitySqueeze(hi, lo, cl);
        const vs = calcVolumeSurge(vo, 20);
        const cloc = calcCloseLocation(hi, lo, cl);
        const ms = analyzeMarketStructure(hi, lo, cl, 3);
        const trig = computeTriggerLevel(ms.swingHighs, px, cl.length, 40);

        // 50-bar reference high EXCLUDING the current bar — including it is
        // self-satisfying, the computeTriggerLevel trap.
        const ref50 = Math.max(...hi.slice(-51, -1));
        const hh252 = Math.max(...hi.slice(-252));
        const win20H = Math.max(...hi.slice(-20)), win20L = Math.min(...lo.slice(-20));

        // Volume level, not slope: the top-down screen records that a 5-bar rvol
        // slope rejects the names whose volume just expanded most.
        const v5 = vo.slice(-5).reduce((x, y) => x + y, 0) / 5;
        const v50 = vo.slice(-50).reduce((x, y) => x + y, 0) / 50;

        // OBV against its own 20-bar RANGE, per the shared-feature semantics note:
        // the cumulative level is not comparable across tickers.
        let obv = 0; const obvSeries: number[] = [];
        for (let k = 1; k < cl.length; k++) {
          obv += cl[k] > cl[k - 1] ? vo[k] : cl[k] < cl[k - 1] ? -vo[k] : 0;
          obvSeries.push(obv);
        }
        const o20 = obvSeries.slice(-20);
        const oHi = Math.max(...o20), oLo = Math.min(...o20);
        const obvPos = oHi > oLo ? (o20[o20.length - 1] - oLo) / (oHi - oLo) : null;

        // ICT, real engine, daily and weekly.
        const ict = runICTEngine(op, hi, lo, cl, ts, "1d");
        const wEnd = wkDateIdx.filter((d) => d < row.date).length;
        const ictW = wEnd > 30
          ? runICTEngine(wk.o.slice(0, wEnd), wk.h.slice(0, wEnd), wk.l.slice(0, wEnd), wk.c.slice(0, wEnd), wk.t.slice(0, wEnd), "1wk")
          : null;
        const bias = readStructuralBias(hi, lo, 3);

        // Elliott Wave: count from the 1-year ATH and the low that followed it.
        let ewPos: string | null = null, ewValid: boolean | null = null, ewScore: number | null = null, ewDir: string | null = null;
        {
          const w = 252;
          const s = { timestamps: ts.slice(-w), open: op.slice(-w), high: hi.slice(-w), low: lo.slice(-w), close: cl.slice(-w), volume: vo.slice(-w) };
          let athIdx = 0; for (let k = 0; k < s.high.length; k++) if (s.high[k] > s.high[athIdx]) athIdx = k;
          let lowIdx = athIdx; for (let k = athIdx; k < s.low.length; k++) if (s.low[k] < s.low[lowIdx]) lowIdx = k;
          const wc = countWaves(s, athIdx, lowIdx, "primary");
          if (wc) { ewPos = wc.structuredPosition ? JSON.stringify(wc.structuredPosition) : wc.position; ewValid = wc.isValid; ewScore = wc.score; ewDir = wc.direction ?? null; }
        }

        const relN = (n: number, etf: string | null) => {
          if (!etf) return null;
          const im = etfIdx.get(etf), cm = etfClose.get(etf);
          if (!im || !cm) return null;
          const j = im.get(row.date);
          const eb = etfBars.get(etf);
          if (j == null || j < n || !eb) return null;
          const eRet = (100 * (eb.c[j - 1] - eb.c[j - 1 - n])) / eb.c[j - 1 - n];
          const sRet = calcNdReturn(cl, n);
          return sRet == null ? null : sRet - eRet;
        };
        const etfRel = (etf: string | null, vs2: string | null, n: number) => {
          if (!etf || !vs2) return null;
          const a1 = etfBars.get(etf), b1 = etfBars.get(vs2);
          const j1 = etfIdx.get(etf)?.get(row.date), j2 = etfIdx.get(vs2)?.get(row.date);
          if (!a1 || !b1 || j1 == null || j2 == null || j1 < n + 1 || j2 < n + 1) return null;
          const r1 = (100 * (a1.c[j1 - 1] - a1.c[j1 - 1 - n])) / a1.c[j1 - 1 - n];
          const r2 = (100 * (b1.c[j2 - 1] - b1.c[j2 - 1 - n])) / b1.c[j2 - 1 - n];
          return r1 - r2;
        };

        out.write(JSON.stringify({
          sym, date: row.date, i, label: row.label, isFocus: focusSet.has(sym),
          price: px, atr: a, atrPct: (100 * a) / px, dollarVol20: row.dollarVol20,
          rootEtf, industryEtf,

          // trend / position
          distSma50Atr: sma50 ? (px - sma50) / a : null,
          distSma200Atr: sma200 ? (px - sma200) / a : null,
          aboveSma50: sma50 ? px > sma50 : null,
          aboveSma200: sma200 ? px > sma200 : null,
          pctFromAth252: (100 * (hh252 - px)) / hh252,
          pctTo50BarHigh: (100 * (ref50 - px)) / px,
          posIn20Range: win20H > win20L ? (px - win20L) / (win20H - win20L) : null,
          ret5: calcNdReturn(cl, 5), ret10: calcNdReturn(cl, 10), ret20: calcNdReturn(cl, 20),
          rsi14: calcRSI(cl, 14),

          // compression
          atrRatio5v20: sq.atrRatio, squeezed: sq.squeezed,
          range10Pct: (100 * (Math.max(...hi.slice(-10)) - Math.min(...lo.slice(-10)))) / px,
          emaConverging: calcEmaConvergence(cl).converging,

          // volume / accumulation
          volRatioLast: vs.volumeRatio,
          volExpansion5v50: v50 > 0 ? v5 / v50 : null,
          rvolTrajectory: calcRvolTrajectory(vo),
          pocketPivots: calcPocketPivots(cl, vo),
          absorption: calcAbsorption(hi, lo, cl, vo),
          closeLocationMean: cloc?.mean ?? null,
          closeLocationFlat: cloc?.flatPrice ?? null,
          rangeAsymmetry: calcRangeAsymmetry(hi, lo, cl),
          moneyFlowPersistence: calcMoneyFlowPersistence(cl, op, vo),
          structuralSpring: calcStructuralSpring(lo, cl, vo),
          obvRangePos: obvPos,
          overheadSupply: calcOverheadSupply(wk.h.slice(0, wEnd), wk.l.slice(0, wEnd), wk.v.slice(0, wEnd), px, 52),

          // structure
          structureBias: ms.structureBias,
          chochDetected: ms.choch.detected, chochHolding: ms.choch.holding ?? null,
          bosDetected: ms.bos.detected, bosHolding: ms.bos.holding ?? null,
          higherLowCount: ms.higherLowCount, higherHighCount: ms.higherHighCount,
          lowerLowCount: ms.lowerLowCount, lowerHighCount: ms.lowerHighCount,
          distToTriggerAtr: trig != null ? (trig - px) / a : null,

          // ICT
          ictState: ict.currentState, ictStateBarsAgo: ict.stateBarIndex != null ? end - 1 - ict.stateBarIndex : null,
          ictSslRaid: ict.sslRaid != null, ictFvg: ict.fvgZone != null,
          ictRetracement: ict.retracementDepth, ictEntryRetracement: ict.entryRetracement,
          ictDistToBslPct: ict.distanceToBslPct, ictBslUnbroken: ict.bslUnbroken,
          ictCisd: ict.cisd?.triggered ?? null,
          ictInvalidated: ict.invalidated,
          ictStateWeekly: ictW ? ictW.currentState : null,
          structuralBias: bias,

          // Elliott Wave
          ewPos, ewValid, ewScore, ewDir,

          // relative strength / sector context
          rel20Spy: relN(20, "SPY"), rel5Spy: relN(5, "SPY"),
          rsAbove20Sma: rsSma20[end - 1] != null && !Number.isNaN(rsLine[end - 1]) ? rsLine[end - 1] > (rsSma20[end - 1] as number) : null,
          relIndustry20: relN(20, industryEtf),
          sectorVsSpy20: etfRel(rootEtf, "SPY", 20),
          industryVsSector20: etfRel(industryEtf, rootEtf, 20),
          sectorBreadth: rootEtf ? breadthBy.get(rootEtf)?.get(row.date) ?? null : null,
          industryBreadth: industryEtf ? breadthBy.get(industryEtf)?.get(row.date) ?? null : null,
        }) + "\n");
        written++;
      }
    }
    await new Promise<void>((res) => out.end(res));   // createWriteStream is async: without this the file is empty and the assertion still passes
    console.log(`features: ${written} rows over ${syms.length} symbols in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    expect(written).toBeGreaterThan(0);
  }, 90 * 60 * 1000);
});
