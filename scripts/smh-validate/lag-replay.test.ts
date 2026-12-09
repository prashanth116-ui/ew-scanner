/**
 * Per-component recognition lag for SMH.
 *
 * Replays the SHIPPED functions point-in-time — every primitive reads the TAIL
 * of its array, so evaluating bar i means fn(arr.slice(0, i + 1)) — and reports
 * how many sessions each component takes to turn bullish after an RS low.
 *
 * Two reference lows: 2026-09-14 (a rotation that worked; quadrant printed
 * LEADING on 09-21) and 2026-11-05 (the current move).
 *
 *   SMH_VALIDATE=1 npx vitest run scripts/smh-validate/lag-replay.test.ts
 */
import { describe, it } from "vitest";
import { calcRRG, calcMansfieldRS, calcMomentumComposite, calcAcceleration } from "@/lib/sector-rotation/math";
import { computeRotationTurn } from "@/lib/sector-rotation/rotation-turn";

const UA = "Mozilla/5.0";
const MEMBERS = "ADI ALAB AMAT AMD ARM ASML ASX AVGO COHR CRDO ENTG GFS INTC KLAC LRCX LSCC MCHP MKSI MPWR MRVL MTSI MU NVDA NXPI ON QCOM SNDK STM SWKS TER TSM TXN UMC".split(" ");

type Series = { d: string[]; c: number[] };

async function series(sym: string): Promise<Series | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=2y&interval=1d`;
  for (let a = 0; a < 3; a++) {
    try {
      const j = await (await fetch(url, { headers: { "User-Agent": UA } })).json();
      const r = j.chart.result[0];
      const q = r.indicators.quote[0];
      const d: string[] = [], c: number[] = [];
      for (let i = 0; i < r.timestamp.length; i++) {
        if (q.close[i] == null) continue;
        d.push(new Date(r.timestamp[i] * 1000).toISOString().slice(0, 10));
        c.push(q.close[i]);
      }
      return { d, c };
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  return null;
}

const smaAt = (a: number[], n: number, i: number) =>
  i + 1 < n ? null : a.slice(i + 1 - n, i + 1).reduce((x, y) => x + y, 0) / n;

describe.skipIf(!process.env.SMH_VALIDATE)("per-component recognition lag", () => {
  it("replays each component point-in-time", async () => {
    const [smh, spy] = await Promise.all([series("SMH"), series("SPY")]);
    if (!smh || !spy) return;

    // Member histories for point-in-time breadth
    const mem = new Map<string, Map<string, number>>();
    const memCloses = new Map<string, Series>();
    for (let i = 0; i < MEMBERS.length; i += 8) {
      const batch = MEMBERS.slice(i, i + 8);
      const got = await Promise.all(batch.map((s) => series(s)));
      batch.forEach((s, k) => {
        if (!got[k]) return;
        memCloses.set(s, got[k]!);
        mem.set(s, new Map(got[k]!.d.map((d, j) => [d, got[k]!.c[j]])));
      });
      if (i + 8 < MEMBERS.length) await new Promise((r) => setTimeout(r, 250));
    }

    // Align SMH to SPY
    const spyByDate = new Map(spy.d.map((d, i) => [d, spy.c[i]]));
    const dates: string[] = [], etf: number[] = [], bench: number[] = [];
    for (let i = 0; i < smh.d.length; i++) {
      const b = spyByDate.get(smh.d[i]);
      if (b == null) continue;
      dates.push(smh.d[i]); etf.push(smh.c[i]); bench.push(b);
    }
    const rs = etf.map((v, i) => v / bench[i]);

    // Point-in-time breadth: % of members above their own SMA50 / SMA20 as of date
    function breadthAt(date: string): { b50: number | null; b20: number | null; n: number } {
      let above50 = 0, above20 = 0, n = 0;
      for (const [sym, s] of memCloses) {
        const idx = s.d.indexOf(date);
        if (idx < 0) continue;
        const s50 = smaAt(s.c, 50, idx), s20 = smaAt(s.c, 20, idx);
        if (s50 == null || s20 == null) continue;
        n++;
        if (s.c[idx] > s50) above50++;
        if (s.c[idx] > s20) above20++;
        void sym;
      }
      return n === 0 ? { b50: null, b20: null, n } : { b50: Math.round((above50 / n) * 100), b20: Math.round((above20 / n) * 100), n };
    }

    type Row = {
      d: string; rsVsFast: number | null; quadrant: string; rsMom: number; rsRat: number;
      mans: number; mom: number; accel: number; stage: string; dir: string; b50: number | null; b20: number | null;
    };

    function replay(from: string): Row[] {
      const out: Row[] = [];
      for (let i = 0; i < dates.length; i++) {
        if (dates[i] < from) continue;
        const e = etf.slice(0, i + 1), b = bench.slice(0, i + 1);
        const rrg = calcRRG(e, b);
        const turn = computeRotationTurn(dates.slice(0, i + 1), e, b, rrg.quadrant);
        const fast = smaAt(rs.slice(0, i + 1), 20, i);
        const br = breadthAt(dates[i]);
        out.push({
          d: dates[i],
          rsVsFast: fast ? ((rs[i] / fast - 1) * 100) : null,
          quadrant: rrg.quadrant, rsMom: rrg.rsMomentum, rsRat: rrg.rsRatio,
          mans: calcMansfieldRS(e, b), mom: calcMomentumComposite(e), accel: calcAcceleration(e),
          stage: turn.stage, dir: turn.direction, b50: br.b50, b20: br.b20,
        });
      }
      return out;
    }

    function show(title: string, rows: Row[], lowDate: string) {
      console.log(`\n=== ${title} (RS low ${lowDate}) ===`);
      console.log("date         RSvs20d  quadrant   rsMom   mansRS    mom3   accel  turn stage           b50  b20");
      for (const r of rows) {
        const mark = r.d === lowDate ? " <-- low" : "";
        console.log(
          `${r.d}  ${(r.rsVsFast == null ? "n/a" : (r.rsVsFast > 0 ? "+" : "") + r.rsVsFast.toFixed(2)).padStart(7)}  ` +
          `${r.quadrant.padEnd(10)} ${r.rsMom.toFixed(1).padStart(6)}  ${r.mans.toFixed(2).padStart(7)}  ` +
          `${r.mom.toFixed(2).padStart(6)}  ${r.accel.toFixed(1).padStart(6)}  ${(r.dir + " " + r.stage).padEnd(22)}` +
          `${String(r.b50 ?? "-").padStart(3)}  ${String(r.b20 ?? "-").padStart(3)}${mark}`
        );
      }
      const li = rows.findIndex((r) => r.d === lowDate);
      if (li < 0) return;
      const lag = (pred: (r: Row) => boolean) => {
        for (let i = li; i < rows.length; i++) if (pred(rows[i])) return `${i - li} sessions (${rows[i].d})`;
        return "not yet";
      };
      console.log(`\nsessions from the RS low until each component turns:`);
      console.log(`  acceleration > 0           ${lag((r) => r.accel > 0)}`);
      console.log(`  RS reclaims its 20d SMA    ${lag((r) => (r.rsVsFast ?? -1) > 0)}`);
      console.log(`  turn direction = UP        ${lag((r) => r.dir === "UP")}`);
      console.log(`  turn stage >= TURN_DETECTED ${lag((r) => ["TURN_DETECTED", "TURN_CONFIRMED", "QUADRANT_CONFIRMED"].includes(r.stage) && r.dir === "UP")}`);
      console.log(`  breadth(50d) >= 60%        ${lag((r) => (r.b50 ?? 0) >= 60)}`);
      console.log(`  breadth(20d) >= 60%        ${lag((r) => (r.b20 ?? 0) >= 60)}`);
      console.log(`  mansfieldRS > 0            ${lag((r) => r.mans > 0)}`);
      console.log(`  momentumComposite > 0      ${lag((r) => r.mom > 0)}`);
      console.log(`  quadrant LEADING/IMPROVING ${lag((r) => r.quadrant === "LEADING" || r.quadrant === "IMPROVING")}`);
      console.log(`  rsMomentum > 100           ${lag((r) => r.rsMom > 100)}`);
    }

    show("SEPT 2026 — a rotation that worked", replay("2026-09-08").filter((r) => r.d <= "2026-10-05"), "2026-09-14");
    show("NOV 2026 — the current move", replay("2026-10-28"), "2026-11-05");
  }, 300_000);
});
