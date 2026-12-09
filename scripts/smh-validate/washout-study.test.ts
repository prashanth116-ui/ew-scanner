/**
 * What rule would have alerted SMH on 2026-11-06 — the first session after the
 * low — and what does that rule cost board-wide?
 *
 * Nothing in the shipped system fires on 11-06 (RS was still below its 5d SMA),
 * so any 11-06 alert has to be a washout-reversal construct rather than a
 * reclaim. Three candidates, each graded against a DRAWDOWN-MATCHED control:
 * all bars sitting in the same washout zone, whether or not the day was up.
 * Grading against all bars would manufacture edge out of mean reversion -- the
 * trap the /prerun/trend section documents.
 *
 *   SMH_VALIDATE=1 npx vitest run scripts/smh-validate/washout-study.test.ts
 */
import { describe, it } from "vitest";

const UA = "Mozilla/5.0";
const ETFS = "SMH IGV XBI XLV XLF XLY XLC XLI XLP XLE XLU XLRE XLB XLK KRE XHB XRT IYT ITA ARKX UFO AIQ CIBR WGMI DTCR BOTZ NLR QTUM GLD TLT HYG EEM UUP MAGS QQQ IWM ARKK".split(" ");
const HORIZONS = [3, 5, 10, 20];
const LOW_LOOKBACK = 60;

type S = { d: string[]; c: number[] };

async function series(sym: string): Promise<S | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=3y&interval=1d`;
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
    } catch { await new Promise((r) => setTimeout(r, 400)); }
  }
  return null;
}

const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const fmt = (n: number) => (isNaN(n) ? "   n/a" : (n >= 0 ? "+" : "") + n.toFixed(2));

describe.skipIf(!process.env.SMH_VALIDATE)("washout-reversal study", () => {
  it("prices every rule that fires on the first up-day off an RS low", async () => {
    const spy = await series("SPY");
    if (!spy) return;
    const spyBy = new Map(spy.d.map((d, i) => [d, spy.c[i]]));

    const data: { etf: string; d: string[]; e: number[]; b: number[]; rs: number[] }[] = [];
    for (let i = 0; i < ETFS.length; i += 8) {
      const batch = ETFS.slice(i, i + 8);
      const got = await Promise.all(batch.map((s) => series(s)));
      batch.forEach((etf, k) => {
        const s = got[k];
        if (!s) return;
        const d: string[] = [], e: number[] = [], b: number[] = [];
        for (let j = 0; j < s.d.length; j++) {
          const sp = spyBy.get(s.d[j]);
          if (sp == null) continue;
          d.push(s.d[j]); e.push(s.c[j]); b.push(sp);
        }
        if (d.length > 200) data.push({ etf, d, e, b, rs: e.map((v, j) => v / b[j]) });
      });
      if (i + 8 < ETFS.length) await new Promise((r) => setTimeout(r, 250));
    }
    console.log(`\nETFs ${data.length}, ~${data[0].d.length} sessions each\n`);

    const fwd = (x: { e: number[]; b: number[] }, i: number, h: number) =>
      i + h >= x.e.length ? null : ((x.e[i + h] / x.e[i]) / (x.b[i + h] / x.b[i]) - 1) * 100;

    // Is bar i inside a washout? RS within 2% of its own LOW_LOOKBACK-bar low.
    const inWashout = (x: { rs: number[] }, i: number) => {
      if (i < LOW_LOOKBACK) return false;
      const lo = Math.min(...x.rs.slice(i - LOW_LOOKBACK + 1, i + 1));
      return x.rs[i] / lo - 1 <= 0.02;
    };

    const RULES: { name: string; hit: (x: typeof data[number], i: number) => boolean }[] = [
      {
        // The literal SMH 11-06 shape: RS printed a 60-bar low yesterday, today RS rose.
        name: "RS 60d low, then 1 up session",
        hit: (x, i) => {
          if (i < LOW_LOOKBACK + 1) return false;
          const prevLow = Math.min(...x.rs.slice(i - LOW_LOOKBACK, i));
          return x.rs[i - 1] <= prevLow * 1.0001 && x.rs[i] > x.rs[i - 1];
        },
      },
      {
        // Capitulation bar then reversal, on absolute price.
        name: "ETF <= -5% day, then >= +2% day",
        hit: (x, i) => {
          if (i < 2) return false;
          const d1 = x.e[i - 1] / x.e[i - 2] - 1;
          const d0 = x.e[i] / x.e[i - 1] - 1;
          return d1 <= -0.05 && d0 >= 0.02;
        },
      },
      {
        // Washout plus two up sessions -- one bar later than 11-06 but still pre-reclaim.
        name: "RS 60d low, then 2 up sessions",
        hit: (x, i) => {
          if (i < LOW_LOOKBACK + 2) return false;
          const prevLow = Math.min(...x.rs.slice(i - LOW_LOOKBACK - 1, i - 1));
          return x.rs[i - 2] <= prevLow * 1.0001 && x.rs[i - 1] > x.rs[i - 2] && x.rs[i] > x.rs[i - 1];
        },
      },
    ];

    // Drawdown-matched control: every bar in the washout zone.
    const ctrl: Record<number, number[]> = {};
    for (const h of HORIZONS) ctrl[h] = [];
    for (const x of data) {
      for (let i = LOW_LOOKBACK; i < x.d.length; i++) {
        if (!inWashout(x, i)) continue;
        for (const h of HORIZONS) { const r = fwd(x, i, h); if (r != null) ctrl[h].push(r); }
      }
    }

    console.log("rule                                  n   /wk " + HORIZONS.map((h) => `fwd${h}d`.padStart(9)).join("") + "   win20d");
    const weeks = (data[0].d.length - LOW_LOOKBACK) / 5;
    const results: { name: string; inc: Record<number, number>; smh: string[] }[] = [];

    for (const rule of RULES) {
      const rows: Record<number, number[]> = {};
      for (const h of HORIZONS) rows[h] = [];
      let n = 0;
      const smhDates: string[] = [];
      for (const x of data) {
        for (let i = LOW_LOOKBACK; i < x.d.length; i++) {
          if (!rule.hit(x, i)) continue;
          n++;
          if (x.etf === "SMH") smhDates.push(x.d[i]);
          for (const h of HORIZONS) { const r = fwd(x, i, h); if (r != null) rows[h].push(r); }
        }
      }
      const w20 = rows[20];
      console.log(
        rule.name.padEnd(36) + String(n).padStart(5) + (n / weeks).toFixed(1).padStart(6) +
        HORIZONS.map((h) => fmt(mean(rows[h])).padStart(9)).join("") +
        ((w20.filter((v) => v > 0).length / w20.length) * 100).toFixed(0).padStart(8) + "%"
      );
      const inc: Record<number, number> = {};
      for (const h of HORIZONS) inc[h] = mean(rows[h]) - mean(ctrl[h]);
      results.push({ name: rule.name, inc, smh: smhDates });
    }

    console.log(
      "CONTROL: all bars in the washout zone".padEnd(36) + String(ctrl[20].length).padStart(5) + "     -" +
      HORIZONS.map((h) => fmt(mean(ctrl[h])).padStart(9)).join("") +
      ((ctrl[20].filter((v) => v > 0).length / ctrl[20].length) * 100).toFixed(0).padStart(8) + "%"
    );

    console.log("\nincrement over the drawdown-matched control (pp):");
    console.log("rule                                " + HORIZONS.map((h) => `fwd${h}d`.padStart(9)).join(""));
    for (const r of results) {
      console.log(r.name.padEnd(36) + HORIZONS.map((h) => fmt(r.inc[h]).padStart(9)).join(""));
    }

    console.log("\nSMH firings, and did 2026-11-06 make the list?");
    for (const r of results) {
      const recent = r.smh.filter((d) => d >= "2026-01-01");
      console.log(`  ${r.name.padEnd(34)} ${r.smh.length} total over 3y | 2026: ${recent.join(", ") || "none"}`);
    }
  }, 600_000);
});
