/**
 * SMH reporting validation — runs the SHIPPED engine, then recomputes every
 * number it reports for SMH from raw Yahoo data fetched independently.
 *
 * Hosted in vitest so it calls `calculateSectorRotation()` itself rather than
 * re-deriving it (a `.mjs` copy would drift from the engine it is checking).
 *
 *   SMH_VALIDATE=1 npx vitest run scripts/smh-validate/validate.test.ts
 */
import { describe, it, expect } from "vitest";
import { calculateSectorRotation } from "@/lib/sector-rotation/sector-rotation";
import { SECTOR_UNIVERSE } from "@/data/sector-universe";
import { SCAN_EXCLUSIONS } from "@/data/index-tiers";
import { SCORING_SIGNALS, COMPOSITE } from "@/lib/sector-rotation/config";

const UA = "Mozilla/5.0";

type Raw = { ts: number[]; closes: number[]; live: number | null; marketTime: number | null };

async function rawChart(sym: string, range = "2y"): Promise<Raw | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=1d`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA } });
      if (!res.ok) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      const j = await res.json();
      const r = j?.chart?.result?.[0];
      if (!r?.timestamp) return null;
      const q = r.indicators.quote[0];
      const ts: number[] = [];
      const closes: number[] = [];
      for (let i = 0; i < r.timestamp.length; i++) {
        if (q.close[i] == null) continue;
        ts.push(r.timestamp[i]);
        closes.push(q.close[i]);
      }
      return { ts, closes, live: r.meta?.regularMarketPrice ?? null, marketTime: r.meta?.regularMarketTime ?? null };
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  return null;
}

const sma = (a: number[], n: number) => (a.length < n ? null : a.slice(-n).reduce((x, y) => x + y, 0) / n);
const roc = (c: number[], n: number) =>
  c.length < n + 1 ? 0 : ((c[c.length - 1] - c[c.length - 1 - n]) / c[c.length - 1 - n]) * 100;
const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
const f = (n: number | null | undefined, d = 2) => (n == null ? "null" : n.toFixed(d));

describe.skipIf(!process.env.SMH_VALIDATE)("SMH reporting validation", () => {
  it("engine output matches an independent recomputation", async () => {
    const result = await calculateSectorRotation();
    const smh = result.sectors.find((s) => s.etf === "SMH");
    expect(smh, "SMH missing from engine output").toBeTruthy();
    if (!smh) return;

    const [smhRaw, spyRaw] = await Promise.all([rawChart("SMH"), rawChart("SPY")]);
    expect(smhRaw && spyRaw).toBeTruthy();
    if (!smhRaw || !spyRaw) return;

    const lastBar = smhRaw.ts[smhRaw.ts.length - 1];
    const lastClose = smhRaw.closes[smhRaw.closes.length - 1];
    console.log("\n=== FRESHNESS ===");
    console.log(`now                  ${new Date().toISOString()}`);
    console.log(`last daily bar       ${day(lastBar)}  (bar stamp ${new Date(lastBar * 1000).toISOString()})`);
    console.log(`regularMarketTime    ${smhRaw.marketTime ? new Date(smhRaw.marketTime * 1000).toISOString() : "?"}`);
    console.log(`last bar close       ${f(lastClose)}`);
    console.log(`live quote price     ${f(smhRaw.live)}`);
    console.log(`partial bar?         ${lastClose === smhRaw.live ? "YES - last bar IS the live tick" : "no"}`);
    console.log(`bars in 2y series    ${smhRaw.closes.length}`);
    console.log(`quotesAsOf (engine)  ${result.quotesAsOf ?? "absent"}`);

    // Momentum / RS, recomputed from raw closes
    const c = smhRaw.closes;
    const w = SCORING_SIGNALS.MOMENTUM_WEIGHTS;
    const mine = { roc63: roc(c, 63), roc126: roc(c, 126), roc189: roc(c, 189), roc252: roc(c, 252) };
    const myMomentum = w.roc63 * mine.roc63 + w.roc126 * mine.roc126 + w.roc189 * mine.roc189 + w.roc252 * mine.roc252;

    const n = Math.min(c.length, spyRaw.closes.length);
    const sc = c.slice(-n);
    const sp = spyRaw.closes.slice(-n);
    const drs: number[] = [];
    for (let i = 0; i < n; i++) drs.push(sp[i] === 0 ? 0 : sc[i] / sp[i]);
    const myMansfield = 100 * (drs[drs.length - 1] / (sma(drs, 200) ?? 1) - 1);

    console.log("\n=== MOMENTUM / RS (engine vs independent) ===");
    console.log(`roc63/126/189/252    ${f(mine.roc63)} / ${f(mine.roc126)} / ${f(mine.roc189)} / ${f(mine.roc252)}`);
    console.log(`momentumComposite    engine ${f(smh.momentumComposite)}   mine ${f(myMomentum)}   delta ${f(smh.momentumComposite - myMomentum)}`);
    console.log(`mansfieldRS          engine ${f(smh.mansfieldRS)}   mine ${f(myMansfield)}   delta ${f(smh.mansfieldRS - myMansfield)}`);
    console.log(`momentumPercentile   ${f(smh.momentumPercentile, 0)}`);
    console.log(`acceleration         ${f(smh.acceleration)}`);
    console.log(`cmf20                ${f(smh.cmf20)}      obvTrend ${smh.obvTrend}`);
    console.log(`rsRatio / rsMomentum ${f(smh.rsRatio)} / ${f(smh.rsMomentum)}   quadrant ${smh.quadrant}`);

    // Breadth, recomputed per member from raw charts
    const def = SECTOR_UNIVERSE.find((s) => s.etf === "SMH");
    const listed = def ? def.stocks.map((s) => s.symbol) : [];
    const excluded = listed.filter((s) => SCAN_EXCLUSIONS.has(s));
    const eligible = listed.filter((s) => !SCAN_EXCLUSIONS.has(s));

    const rows: { sym: string; price: number | null; mySma50: number | null; mySma50Prev: number | null }[] = [];
    for (let i = 0; i < eligible.length; i += 8) {
      const batch = eligible.slice(i, i + 8);
      const charts = await Promise.all(batch.map((s) => rawChart(s, "1y")));
      batch.forEach((sym, k) => {
        const ch = charts[k];
        rows.push({
          sym,
          price: ch?.live ?? null,
          mySma50: ch ? sma(ch.closes, 50) : null, // includes today's partial bar
          mySma50Prev: ch ? sma(ch.closes.slice(0, -1), 50) : null, // closed bars only
        });
      });
      if (i + 8 < eligible.length) await new Promise((r) => setTimeout(r, 250));
    }

    const resolvable = rows.filter((r) => r.price != null && r.mySma50 != null);
    const above = resolvable.filter((r) => r.price! > r.mySma50!);
    const abovePrev = resolvable.filter((r) => r.price! > r.mySma50Prev!);
    const myBreadth = Math.round((above.length / resolvable.length) * 100);
    const myBreadthPrev = Math.round((abovePrev.length / resolvable.length) * 100);

    console.log("\n=== BREADTH (engine vs independent) ===");
    console.log(`listed               ${listed.length}`);
    console.log(`SCAN_EXCLUSIONS      ${excluded.length}  [${excluded.join(" ") || "none"}]  <- do not vote`);
    console.log(`eligible / resolved  ${eligible.length} / ${resolvable.length}  (Tier-1 min ${SCORING_SIGNALS.BREADTH_MIN_CONSTITUENTS})`);
    console.log(`engine breadthPct    ${f(smh.breadthPct, 0)}   estimated=${smh.breadthEstimated ?? false}`);
    console.log(`mine (SMA50 incl today)  ${myBreadth}%  (${above.length}/${resolvable.length})`);
    console.log(`mine (SMA50 closed bars) ${myBreadthPrev}%  (${abovePrev.length}/${resolvable.length})`);
    const disagree = resolvable.filter((r) => r.price! > r.mySma50! !== r.price! > r.mySma50Prev!);
    console.log(`members flipping on that choice: ${disagree.map((d) => d.sym).join(" ") || "none"}`);
    const unresolved = rows.filter((r) => r.price == null || r.mySma50 == null);
    console.log(`unresolved members: ${unresolved.map((u) => u.sym).join(" ") || "none"}`);
    console.log("\nper-member (live price vs my SMA50):");
    for (const r of rows) {
      const pct = r.price != null && r.mySma50 ? ((r.price - r.mySma50) / r.mySma50) * 100 : null;
      const state = pct == null ? " n/a " : pct > 0 ? "ABOVE" : "below";
      console.log(`  ${r.sym.padEnd(5)} px ${f(r.price).padStart(9)}  sma50 ${f(r.mySma50).padStart(9)}  ${state}  ${f(pct)}%`);
    }

    console.log("\n=== COMPOSITE ===");
    console.log(`compositeScore       ${f(smh.compositeScore, 0)}`);
    console.log(`dataQuality          ${f(smh.dataQuality, 0)}`);
    console.log(`breakdown            ${JSON.stringify(smh.dataQualityBreakdown)}`);
    console.log(`BASE_WEIGHTS         ${JSON.stringify(COMPOSITE.BASE_WEIGHTS)}`);
    console.log(`smartMoneyScore      ${f(smh.smartMoneyScore)}   insiderBuys ${smh.aggregateInsiderBuys}`);
    console.log(`trend ${smh.trend} ${smh.trendArrow}   stealth ${smh.stealthAccumulation}`);
    console.log(`flowPriceDiv ${smh.flowPriceDivergence}  breadthDiv ${smh.breadthDivergence}  accelInflection ${smh.accelerationInflection}`);

    // Rotation turn dates vs the RS line
    const rs: { d: string; v: number }[] = [];
    const spyByTs = new Map(spyRaw.ts.map((t, i) => [t, spyRaw.closes[i]]));
    for (let i = 0; i < smhRaw.ts.length; i++) {
      const b = spyByTs.get(smhRaw.ts[i]);
      if (b) rs.push({ d: day(smhRaw.ts[i]), v: smhRaw.closes[i] / b });
    }
    console.log("\n=== ROTATION TURN ===");
    console.log(JSON.stringify(smh.rotationTurn, null, 2));
    console.log("\nRS line (SMH/SPY) last 15 sessions vs its own 20d SMA:");
    for (let i = Math.max(0, rs.length - 15); i < rs.length; i++) {
      const s20 = sma(rs.slice(0, i + 1).map((x) => x.v), 20);
      const s50 = sma(rs.slice(0, i + 1).map((x) => x.v), 50);
      console.log(
        `  ${rs[i].d}  rs ${rs[i].v.toFixed(5)}  sma20 ${s20 ? s20.toFixed(5) : "n/a"} ${s20 ? (rs[i].v > s20 ? "above" : "BELOW") : ""}  sma50 ${s50 ? s50.toFixed(5) : "n/a"} ${s50 ? (rs[i].v > s50 ? "above" : "BELOW") : ""}`
      );
    }

    // Assertions: the engine must agree with an independent recomputation.
    expect(Math.abs(smh.momentumComposite - myMomentum), "momentumComposite drift").toBeLessThan(0.5);
    expect(Math.abs(smh.mansfieldRS - myMansfield), "mansfieldRS drift").toBeLessThan(0.5);
    expect(smh.breadthPct, "breadthPct should be Tier-1 for a 34-name basket").not.toBeNull();
    expect(Math.abs((smh.breadthPct ?? 0) - myBreadth), "breadthPct drift").toBeLessThanOrEqual(6);
  }, 300_000);
});
