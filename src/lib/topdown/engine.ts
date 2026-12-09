/**
 * Top-down screen — fetch and orchestration.
 *
 * SERVER-ONLY. The scoring definitions live in `screen.ts`, which is isomorphic; only the
 * fetching and the cascade order are here.
 *
 * THE CASCADE IS ALSO THE COST CONTROL. Rungs 1 and 2 are answered from 23 ETF charts
 * (SPY + 11 sectors + 11 industries), and stock charts are fetched only for industries
 * that cleared both. On a board where two industries are working that is ~80 stock charts
 * rather than the ~460 a flat scan of the universe would need. A screen whose first two
 * questions are about baskets should not be paying per-stock to ask them.
 *
 * Industry charts are fetched even when the parent sector fails, because they cost 11
 * calls and they are what turns a short result into a readable one: "nothing qualified"
 * and "nothing qualified, and here is which industries were leading their sector" are
 * different messages, and only the second can be acted on tomorrow.
 */

import "server-only";

import { fetchYahooChart, fetchBatchQuotes, type BatchQuote } from "@/lib/prerun/data";
import { QUALITY_GATES, TOP_DOWN } from "@/lib/sector-rotation/config";
import { SUB_SECTOR_PARENT } from "@/lib/sector-rotation/sub-sector-constants";
import { SECTOR_UNIVERSE } from "@/data/sector-universe";
import { SCAN_EXCLUSIONS } from "@/data/index-tiers";
import { FOCUS_LIST } from "@/data/focus-list";
import { chainFor, screenableIndustries, rootSectors, industriesWithoutMembers } from "./chain";
import { alignSeries, readRelStrength, readSetup, readExpansion, readRisk } from "./screen";
import type {
  TopDownResult, TopDownCandidate, IndustryGate, TopDownFailure, RelStrengthReading,
} from "./types";

const BENCHMARK = "SPY";
const CHART_RANGE = "1y";
/** Concurrent chart fetches, matching the preset cron's batch size. */
const BATCH_SIZE = 15;

/** An unmeasured rung — never a pass. Used when a chart could not be fetched. */
const UNREAD: RelStrengthReading = {
  rel: null, relSlow: null, rsAboveSma: null, pass: false, complete: false,
};

interface Chart {
  closes: number[];
  volumes: number[];
  highs: number[];
  lows: number[];
  timestamps: number[];
}

export interface TopDownOptions {
  /** Restrict candidates to FOCUS_LIST members. */
  focusOnly?: boolean;
  /** Return every screened name with its readings, for threshold calibration. */
  includeAll?: boolean;
  /** Abort further stock batches past this epoch-ms and report `truncated`. */
  deadlineMs?: number;
}

export async function runTopDownScreen(opts: TopDownOptions = {}): Promise<TopDownResult> {
  const { focusOnly = false, includeAll = false, deadlineMs } = opts;
  let chartsFetched = 0;
  let truncated = false;

  async function fetchCharts(symbols: string[]): Promise<Map<string, Chart | null>> {
    const out = new Map<string, Chart | null>();
    for (let i = 0; i < symbols.length; i += BATCH_SIZE) {
      const batch = symbols.slice(i, i + BATCH_SIZE);
      const charts = await Promise.all(
        batch.map((s) => fetchYahooChart(s, CHART_RANGE, "1d").catch(() => null)),
      );
      chartsFetched += batch.length;
      for (let j = 0; j < batch.length; j++) out.set(batch[j], charts[j]);
    }
    return out;
  }

  /**
   * Members this basket is the resolved industry for.
   *
   * The `chainFor` filter is what keeps a multi-listed symbol off the board twice. ORCL is
   * in IGV, XLK and AIQ; screening it against two of them would produce two rows with two
   * different rung-3 answers and no way to tell which one the trade is.
   */
  const membersOf = (etf: string): string[] => {
    const basket = SECTOR_UNIVERSE.find((b) => b.etf === etf);
    if (!basket) return [];
    return basket.stocks
      .map((s) => s.symbol)
      .filter((sym) => !SCAN_EXCLUSIONS.has(sym))
      .filter((sym) => chainFor(sym).industryEtf === etf)
      .filter((sym) => !focusOnly || FOCUS_LIST.has(sym));
  };

  // ── Rung 1: sectors vs SPY ──

  const sectors = rootSectors();
  const industries = screenableIndustries();
  const etfCharts = await fetchCharts([
    BENCHMARK,
    ...sectors.map((s) => s.etf),
    ...industries.map((i) => i.etf),
  ]);
  const spy = etfCharts.get(BENCHMARK) ?? null;

  const sectorReadings = new Map<string, RelStrengthReading>();
  for (const s of sectors) {
    const chart = etfCharts.get(s.etf);
    if (!spy || !chart) {
      sectorReadings.set(s.etf, UNREAD);
      continue;
    }
    const { a, b } = alignSeries(chart.timestamps, chart.closes, spy.timestamps, spy.closes);
    sectorReadings.set(s.etf, readRelStrength(a, b));
  }

  // ── Rung 2: industries vs their own sector ──

  const gates: IndustryGate[] = [];
  for (const ind of industries) {
    // Every screenable industry has a parent by construction (chain.ts), and that parent
    // is a root sector, so both lookups resolve.
    const sectorEtf = SUB_SECTOR_PARENT[ind.etf] ?? ind.etf;
    const sectorReading = sectorReadings.get(sectorEtf) ?? UNREAD;
    const indChart = etfCharts.get(ind.etf);
    const secChart = etfCharts.get(sectorEtf);

    let industryReading: RelStrengthReading = UNREAD;
    if (indChart && secChart) {
      const { a, b } = alignSeries(indChart.timestamps, indChart.closes, secChart.timestamps, secChart.closes);
      industryReading = readRelStrength(a, b);
    }

    gates.push({
      industryEtf: ind.etf,
      industryName: ind.displayName,
      sectorEtf,
      sectorName: SECTOR_UNIVERSE.find((s) => s.etf === sectorEtf)?.displayName ?? sectorEtf,
      sector: sectorReading,
      industry: industryReading,
      open: sectorReading.pass && industryReading.pass,
      memberCount: membersOf(ind.etf).length,
      screenedCount: 0,
    });
  }

  // ── Rungs 3-6: stocks inside the open industries ──

  const openGates = gates.filter((g) => g.open && g.memberCount > 0);
  const symbolsByIndustry = new Map<string, string[]>();
  for (const g of openGates) symbolsByIndustry.set(g.industryEtf, membersOf(g.industryEtf));

  const allSymbols = [...new Set([...symbolsByIndustry.values()].flat())];
  const quotes: Map<string, BatchQuote> = allSymbols.length
    ? await fetchBatchQuotes(allSymbols).catch(() => new Map<string, BatchQuote>())
    : new Map<string, BatchQuote>();

  /** Same liquidity pre-gate the rotation tracker applies before spending a chart call. */
  const liquid = (sym: string): boolean => {
    const q = quotes.get(sym);
    if (!q || !(q.price > 0)) return false;
    if (q.price < QUALITY_GATES.MIN_PRICE) return false;
    return q.price * q.avgVolume10d >= QUALITY_GATES.MIN_DOLLAR_VOLUME;
  };

  const candidates: TopDownCandidate[] = [];
  let stocksScreened = 0;

  for (const g of openGates) {
    if (truncated) break;
    const indChart = etfCharts.get(g.industryEtf);
    if (!indChart) continue;
    const symbols = (symbolsByIndustry.get(g.industryEtf) ?? []).filter(liquid);

    for (let i = 0; i < symbols.length; i += BATCH_SIZE) {
      if (deadlineMs !== undefined && Date.now() > deadlineMs) {
        truncated = true;
        break;
      }
      const batch = symbols.slice(i, i + BATCH_SIZE);
      const charts = await Promise.all(
        batch.map((sym) => fetchYahooChart(sym, CHART_RANGE, "1d").catch(() => null)),
      );
      chartsFetched += batch.length;

      for (let j = 0; j < batch.length; j++) {
        const chart = charts[j];
        const quote = quotes.get(batch[j]);
        if (!chart || !quote) continue;
        stocksScreened++;
        g.screenedCount++;
        candidates.push(evaluate(batch[j], quote.name ?? batch[j], chart, indChart, g));
      }
    }
  }

  // Ranked by rung 3 — relative strength against the industry the name was screened in.
  // DISPLAY ORDER, NOT A SCORE: the screen is six gates, and nothing here has been fitted
  // to forward returns. Ordering by the leaf rung at least ranks by the one thing the
  // cascade's own thesis says distinguishes two names inside the same open industry.
  const byRung3 = (a: TopDownCandidate, b: TopDownCandidate) =>
    (b.stock.rel ?? -Infinity) - (a.stock.rel ?? -Infinity);

  return {
    asOf: new Date().toISOString().slice(0, 10),
    benchmark: BENCHMARK,
    industries: gates.sort(
      (a, b) => Number(b.open) - Number(a.open) || (b.industry.rel ?? -Infinity) - (a.industry.rel ?? -Infinity),
    ),
    qualified: candidates.filter((c) => c.qualifies).sort(byRung3),
    nearMisses: candidates.filter((c) => !c.qualifies && c.conditionsMet === 5).sort(byRung3),
    ...(includeAll ? { allScreened: [...candidates].sort(byRung3) } : {}),
    diagnostics: {
      sectorsChecked: sectors.length,
      sectorsPassing: [...sectorReadings.values()].filter((r) => r.pass).length,
      industriesChecked: gates.length,
      industriesOpen: openGates.length,
      stocksScreened,
      failedAtCounts: candidates.reduce<Record<string, number>>((acc, c) => {
        const key = c.failedAt ?? "PASSED";
        acc[key] = (acc[key] ?? 0) + 1;
        return acc;
      }, {}),
      industriesWithoutMembers: industriesWithoutMembers(),
      sectorsWithoutIndustries: sectors
        .map((s) => s.etf)
        .filter((etf) => !industries.some((i) => SUB_SECTOR_PARENT[i.etf] === etf))
        .sort(),
      chartsFetched,
      truncated,
    },
  };
}

function evaluate(
  symbol: string,
  name: string,
  chart: Chart,
  indChart: Chart,
  gate: IndustryGate,
): TopDownCandidate {
  const chain = chainFor(symbol);
  const aligned = alignSeries(chart.timestamps, chart.closes, indChart.timestamps, indChart.closes);

  const tooShort = chart.closes.length < TOP_DOWN.MIN_BARS;
  const stock = tooShort ? UNREAD : readRelStrength(aligned.a, aligned.b);
  const setup = readSetup(chart.closes, chart.highs, chart.lows);
  const expansion = readExpansion(chart.volumes, aligned.a, aligned.b);
  const risk = readRisk(chart.closes, chart.highs, chart.lows);

  // Stage order matters: `failedAt` names the FIRST thing that went wrong, so a reader
  // watching a near-miss knows the one fact to wait for rather than a list of six.
  let failedAt: TopDownFailure | null = null;
  if (chain.industryEtf === null) failedAt = "NO_INDUSTRY";
  else if (tooShort) failedAt = "NO_DATA";
  else if (!gate.sector.pass) failedAt = "SECTOR";
  else if (!gate.industry.pass) failedAt = "INDUSTRY";
  else if (!stock.pass) failedAt = "STOCK_RS";
  else if (!setup.pass) failedAt = "SETUP";
  else if (!expansion.pass) failedAt = "EXPANSION";
  else if (!risk.pass) failedAt = "RISK";

  const conditionsMet =
    Number(gate.sector.pass) + Number(gate.industry.pass) + Number(stock.pass) +
    Number(setup.pass) + Number(expansion.pass) + Number(risk.pass);

  return {
    symbol,
    name,
    price: Math.round(chart.closes[chart.closes.length - 1] * 100) / 100,
    chain,
    sector: gate.sector,
    industry: gate.industry,
    stock,
    setup,
    expansion,
    risk,
    qualifies: failedAt === null,
    failedAt,
    conditionsMet,
  };
}
