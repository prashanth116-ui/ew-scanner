"use client";

import { useState, useCallback, useEffect, useMemo, useRef, Suspense, Fragment, memo } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Activity,
  Search,
  FileSpreadsheet,
  FileDown,
  Loader2,
  ChevronRight,
  X,
  TrendingDown,
  TrendingUp,
  Clock,
  BarChart3,
  Save,
  FolderOpen,
  Trash2,
  ArrowUpDown,
  Layers,
  AlertTriangle,
  ListPlus,
  Bell,
  Check,
  LayoutGrid,
  List,
} from "lucide-react";
import Link from "next/link";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import * as Select from "@radix-ui/react-select";
import { UNIVERSES, UNIVERSE_KEYS, type UniverseKey } from "@/data/ew-universes";
import { ScannerCTA } from "@/components/scanner-cta";
import {
  scoreBatchEnhanced,
  type EnrichedQuoteInput,
} from "@/lib/ew-wave/scoring";
import { exportEnhancedToExcel, exportEnhancedToCsv } from "@/lib/ew-wave/export";
import type {
  ScannerMode,
  EnhancedScoredCandidate,
  DeepAnalysisResult,
  PriceSeries,
  SavedScan,
} from "@/lib/ew-wave/types";
import { SCANNER_MODES, getModeConfig, applyModeFilters } from "@/lib/ew-wave/scanner-modes";
import { saveScan, loadScans, deleteScan, loadCustomUniverses, type CustomUniverse } from "@/lib/ew-wave/watchlist";
import { loadWatchlists, addToWatchlist } from "@/lib/ew-wave/watchlists";
import { confirmMultiTimeframe, getWaveStatusInfo, countWaves, computeForwardTargets } from "@/lib/ew-wave/wave-counter";
import { computeReliabilityScore } from "@/lib/ew-wave/reliability";
import { EWSparkline } from "@/components/ew-sparkline";
import { EWFibBar } from "@/components/ew-fib-bar";
import { EWSectorHeatmap } from "@/components/ew-sector-heatmap";
import { EWDeepChart } from "@/components/ew-deep-chart";
import { EWUniverseBuilder } from "@/components/ew-universe-builder";
import { EWAlertConfig } from "@/components/ew-alert-config";
import { useDebounce } from "@/lib/hooks/use-debounce";
import { useCollapsibleSections } from "@/lib/hooks/use-collapsible-sections";
import { recordSignals, fetchClientHitRates, type HitRateEntry } from "@/lib/signal-client";
import { checkTargetResistance } from "@/lib/ew-wave/resistance";
import { ProgressBar } from "@/components/progress-bar";
import { loadFromCache, saveToCache } from "@/lib/scan-cache";
import { StalenessLabel } from "@/components/staleness-label";
import { HitRateDashboard } from "@/components/hit-rate-dashboard";
import { loadSectorRotation, SECTOR_ROTATION_CACHE_KEY, SECTOR_ROTATION_TTL_MS } from "@/lib/sector-rotation/storage";
import type { RRGQuadrant } from "@/lib/sector-rotation/types";
import { buildSectorQuadrantMap, RRG_QUADRANTS, type SectorQuadrantMap } from "@/lib/sector-quadrant-map";
import { getSectorForTicker } from "@/data/prerun-universe";

const HTF_OPTIONS = ["Monthly", "Weekly"] as const;
const LTF_OPTIONS = ["Daily", "4H", "1H"] as const;

const BATCH_SIZE = 10;
const BATCH_DELAY = 500;
const LABEL_TOP_N = 30;
const LABEL_MIN_SCORE = 0.65; // 65% normalized score — cuts ~40% of AI label calls

type SortKey = "score" | "decline" | "recovery" | "sector" | "confidence";
type GroupKey = "none" | "sector" | "confidence";

type FibFilterValue = "all" | "golden" | "deep" | "shallow";
type VolFilterValue = "all" | "expanding" | "contracting";
type MtfFilterValue = "all" | "confirmed" | "conflicting";

interface Preset {
  name: string;
  shortName: string;
  description: string;
  mode: ScannerMode;
  htf: string;
  ltf: string;
  minDecline: number;
  minMonths: number;
  minRecovery: number;
  fibFilter?: FibFilterValue;
  volFilter?: VolFilterValue;
  mtfFilter?: MtfFilterValue;
  sectorFilter?: string;
  quadrantFilter?: string;
}

const PRESETS: Preset[] = [
  {
    name: "Deep Value W2",
    shortName: "Deep Value",
    description: "Classic beaten-down stocks recovering from golden zone. High conviction, fewer results.",
    mode: "wave2",
    htf: "Weekly",
    ltf: "Daily",
    minDecline: 40,
    minMonths: 6,
    minRecovery: 10,
  },
  {
    name: "Quality Pullback W4",
    shortName: "Pullback",
    description: "Strong stocks with shallow dips — high win rate. Best for trending markets.",
    mode: "wave4",
    htf: "Weekly",
    ltf: "Daily",
    minDecline: 15,
    minMonths: 3,
    minRecovery: 20,
  },
  {
    name: "Momentum Top W5",
    shortName: "Topping",
    description: "Near ATH with exhaustion signals. Use for short/exit timing, not entries.",
    mode: "wave5",
    htf: "Weekly",
    ltf: "Daily",
    minDecline: 5,
    minMonths: 1,
    minRecovery: 80,
  },
  {
    name: "Breakout",
    shortName: "Breakout",
    description: "Recovered most of decline with volume. New impulse wave starting.",
    mode: "breakout",
    htf: "Weekly",
    ltf: "Daily",
    minDecline: 20,
    minMonths: 3,
    minRecovery: 40,
  },
  {
    name: "Aggressive W2",
    shortName: "Wide Net",
    description: "Wider net, catches early recoveries before they're obvious. More results, lower avg quality.",
    mode: "wave2",
    htf: "Weekly",
    ltf: "Daily",
    minDecline: 25,
    minMonths: 3,
    minRecovery: 5,
  },
  {
    name: "High Conviction",
    shortName: "Conviction",
    description: "Golden zone + confirmed volume + MTF alignment. Fewest, highest-quality results.",
    mode: "wave2",
    htf: "Weekly",
    ltf: "Daily",
    minDecline: 20,
    minMonths: 3,
    minRecovery: 10,
    fibFilter: "golden",
    volFilter: "expanding",
    mtfFilter: "confirmed",
  },
  {
    name: "Leading Sectors",
    shortName: "Leading",
    description: "Only scan sectors in RRG LEADING quadrant. Ride sector momentum.",
    mode: "wave2",
    htf: "Weekly",
    ltf: "Daily",
    minDecline: 20,
    minMonths: 3,
    minRecovery: 10,
    quadrantFilter: "LEADING",
  },
  {
    name: "Tech Deep Value",
    shortName: "Tech Value",
    description: "Technology sector only, deep pullbacks. Concentrated tech recovery plays.",
    mode: "wave2",
    htf: "Weekly",
    ltf: "Daily",
    minDecline: 30,
    minMonths: 3,
    minRecovery: 5,
    sectorFilter: "Technology",
  },
];

export default function EWScannerPageWrapper() {
  return (
    <>
      <Suspense fallback={null}>
        <EWScannerPage />
      </Suspense>
      <ScannerCTA />
    </>
  );
}

function EWScannerPage() {
  const searchParams = useSearchParams();
  const router = useRouter();

  // Initialize state from URL search params (Enhancement 2: URL state sync)
  const initMode = (searchParams.get("mode") as ScannerMode) || "wave2";
  const initModeConfig = getModeConfig(initMode);
  const [htf, setHtf] = useState<string>(searchParams.get("htf") || "Monthly");
  const [ltf, setLtf] = useState<string>(searchParams.get("ltf") || "Daily");
  const [universe, setUniverse] = useState<string>(searchParams.get("universe") || "Full");
  const [mode, setMode] = useState<ScannerMode>(initMode);

  // Default sliders from mode config, with URL override
  const modeConfig = getModeConfig(mode);
  const [minDecline, setMinDecline] = useState(
    searchParams.has("minDecline") ? Number(searchParams.get("minDecline")) : initModeConfig.defaults.minDecline
  );
  const [minMonths, setMinMonths] = useState(
    searchParams.has("minMonths") ? Number(searchParams.get("minMonths")) : initModeConfig.defaults.minMonths
  );
  const [minRecovery, setMinRecovery] = useState(
    searchParams.has("minRecovery") ? Number(searchParams.get("minRecovery")) : initModeConfig.defaults.minRecovery
  );

  const [fibFilter, setFibFilter] = useState<FibFilterValue>((searchParams.get("fibFilter") as FibFilterValue) || "all");
  const [volFilter, setVolFilter] = useState<VolFilterValue>((searchParams.get("volFilter") as VolFilterValue) || "all");
  const [mtfFilter, setMtfFilter] = useState<MtfFilterValue>((searchParams.get("mtfFilter") as MtfFilterValue) || "all");
  const [sectorFilter, setSectorFilter] = useState<string>(searchParams.get("sectorFilter") || "All");
  const [quadrantFilter, setQuadrantFilter] = useState<string>(searchParams.get("quadrantFilter") || "All");

  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState("");
  const [results, setResults] = useState<EnhancedScoredCandidate[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [labeling, setLabeling] = useState(false);

  // AbortController refs for cancelling in-flight requests
  const scanAbort = useRef<AbortController | null>(null);
  const deepAbort = useRef<AbortController | null>(null);

  // Debounced slider values for expensive recomputation
  const debouncedDecline = useDebounce(minDecline, 300);
  const debouncedMonths = useDebounce(minMonths, 300);
  const debouncedRecovery = useDebounce(minRecovery, 300);

  // Abort all in-flight on unmount
  useEffect(() => {
    return () => {
      scanAbort.current?.abort();
      deepAbort.current?.abort();
      tickerAbort.current?.abort();
    };
  }, []);

  const [deepTicker, setDeepTicker] = useState<string | null>(null);
  const [deepCandidate, setDeepCandidate] = useState<EnhancedScoredCandidate | null>(null);
  const [deepAnalysis, setDeepAnalysis] = useState<string>("");
  const [deepStructured, setDeepStructured] = useState<DeepAnalysisResult | null>(null);
  const [deepLoading, setDeepLoading] = useState(false);
  const [deepTab, setDeepTab] = useState<"analysis" | "chart">("analysis");

  const reliabilityScore = useMemo(() => {
    if (!deepCandidate?.waveCount) return null;
    return computeReliabilityScore(deepCandidate);
  }, [deepCandidate]);

  const [sortBy, setSortBy] = useState<SortKey>((searchParams.get("sortBy") as SortKey) || "score");
  const [groupBy, setGroupBy] = useState<GroupKey>((searchParams.get("groupBy") as GroupKey) || "none");
  const [viewMode, setViewMode] = useState<"detailed" | "compact">((searchParams.get("viewMode") as "detailed" | "compact") || "detailed");

  const [savedScans, setSavedScans] = useState<SavedScan[]>([]);
  const [showSaved, setShowSaved] = useState(false);
  const [showUniverseBuilder, setShowUniverseBuilder] = useState(false);
  const [customUniverses, setCustomUniverses] = useState<CustomUniverse[]>(() => loadCustomUniverses());
  const [apiKeyMissing, setApiKeyMissing] = useState(false);
  const [showAlertConfig, setShowAlertConfig] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);

  // Sector rotation quadrant data (cached from /sectors page)
  const [sectorRotation, setSectorRotation] = useState<{ sector: string; quadrant: RRGQuadrant }[] | null>(null);
  // Sector quadrant map for pre-scan filtering
  const [sectorQuadrantMap, setSectorQuadrantMap] = useState<SectorQuadrantMap | null>(null);

  // Deep analysis phases
  const [deepPhase, setDeepPhase] = useState<string>("Analyzing...");

  // Progress bar state for scan
  const [scannedCount, setScannedCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);

  // Collapsible left panel sections (stores collapsed section keys)
  const { collapsed, toggleSection } = useCollapsibleSections(undefined, "ew-main");

  // Debounced URL write-back (Enhancement 2)
  const debouncedMode = useDebounce(mode, 300);
  const debouncedUniverse = useDebounce(universe, 300);
  const debouncedHtf = useDebounce(htf, 300);
  const debouncedLtf = useDebounce(ltf, 300);
  const debouncedSortBy = useDebounce(sortBy, 300);
  const debouncedGroupBy = useDebounce(groupBy, 300);
  const debouncedViewMode = useDebounce(viewMode, 300);

  useEffect(() => {
    // Don't update URL if we're loading a saved scan
    if (searchParams.has("loadScan")) return;
    const params = new URLSearchParams();
    const defaults = getModeConfig(debouncedMode).defaults;
    if (debouncedMode !== "wave2") params.set("mode", debouncedMode);
    if (debouncedUniverse !== "Full") params.set("universe", debouncedUniverse);
    if (debouncedHtf !== "Monthly") params.set("htf", debouncedHtf);
    if (debouncedLtf !== "Daily") params.set("ltf", debouncedLtf);
    if (debouncedDecline !== defaults.minDecline) params.set("minDecline", String(debouncedDecline));
    if (debouncedMonths !== defaults.minMonths) params.set("minMonths", String(debouncedMonths));
    if (debouncedRecovery !== defaults.minRecovery) params.set("minRecovery", String(debouncedRecovery));
    if (debouncedSortBy !== "score") params.set("sortBy", debouncedSortBy);
    if (debouncedGroupBy !== "none") params.set("groupBy", debouncedGroupBy);
    if (debouncedViewMode !== "detailed") params.set("viewMode", debouncedViewMode);
    if (fibFilter !== "all") params.set("fibFilter", fibFilter);
    if (volFilter !== "all") params.set("volFilter", volFilter);
    if (mtfFilter !== "all") params.set("mtfFilter", mtfFilter);
    if (sectorFilter !== "All") params.set("sectorFilter", sectorFilter);
    if (quadrantFilter !== "All") params.set("quadrantFilter", quadrantFilter);
    const qs = params.toString();
    router.replace(qs ? `/?${qs}` : "/", { scroll: false });
  }, [debouncedMode, debouncedUniverse, debouncedHtf, debouncedLtf, debouncedDecline, debouncedMonths, debouncedRecovery, debouncedSortBy, debouncedGroupBy, debouncedViewMode, fibFilter, volFilter, mtfFilter, sectorFilter, quadrantFilter, router]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hit rates from Supabase
  const [hitRates, setHitRates] = useState<HitRateEntry[]>([]);

  // Single-ticker search
  const [tickerSearch, setTickerSearch] = useState("");
  const [tickerSearching, setTickerSearching] = useState(false);
  const [tickerResult, setTickerResult] = useState<EnhancedScoredCandidate | null>(null);
  const [tickerLabel, setTickerLabel] = useState<string | null>(null);
  const [tickerError, setTickerError] = useState<string | null>(null);
  const tickerAbort = useRef<AbortController | null>(null);

  // Load saved scans, custom universes, cached results, and sector rotation on mount
  useEffect(() => {
    setSavedScans(loadScans());
    setCustomUniverses(loadCustomUniverses());
    // Load cached results on mount
    const cached = loadFromCache<EnhancedScoredCandidate[]>("ew-scan-v1", 30 * 60 * 1000);
    if (cached && cached.length > 0) {
      setResults(cached);
    }
    // Load cached sector rotation data
    const rotation = loadSectorRotation();
    if (rotation?.sectors) {
      setSectorRotation(
        rotation.sectors.map((s) => ({ sector: s.sector, quadrant: s.quadrant }))
      );
    }
    // Build sector quadrant map for pre-scan filtering
    setSectorQuadrantMap(buildSectorQuadrantMap());
  }, []);

  // Refresh sector rotation/quadrant data when tab regains focus
  useEffect(() => {
    const handler = () => {
      if (document.visibilityState !== "visible") return;
      const rotation = loadSectorRotation();
      if (rotation?.sectors) {
        setSectorRotation(
          rotation.sectors.map((s) => ({ sector: s.sector, quadrant: s.quadrant }))
        );
      }
      setSectorQuadrantMap(buildSectorQuadrantMap());
    };
    document.addEventListener("visibilitychange", handler);
    return () => document.removeEventListener("visibilitychange", handler);
  }, []);

  // Load scan from URL param (from history page)
  useEffect(() => {
    const scanId = searchParams.get("loadScan");
    if (!scanId) return;
    const scan = loadScans().find((s) => s.id === scanId);
    if (scan) {
      handleLoadScan(scan);
    }
    // Clear param from URL
    router.replace("/", { scroll: false });
  }, [searchParams, router]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch hit rates when mode changes
  useEffect(() => {
    fetchClientHitRates("ew", mode).then(setHitRates).catch(() => {});
  }, [mode]);

  // Deep link support: auto-search when ?ticker= param is present
  useEffect(() => {
    const ticker = searchParams.get("ticker");
    if (ticker) {
      setTickerSearch(ticker.toUpperCase());
      const timer = setTimeout(() => runTickerSearch(), 500);
      return () => clearTimeout(timer);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Update slider defaults when mode changes
  const handleModeChange = useCallback((newMode: ScannerMode) => {
    setMode(newMode);
    const cfg = getModeConfig(newMode);
    setMinDecline(cfg.defaults.minDecline);
    setMinMonths(cfg.defaults.minMonths);
    setMinRecovery(cfg.defaults.minRecovery);
    setFibFilter("all");
    setVolFilter("all");
    setMtfFilter("all");
  }, []);

  // Apply a preset (cheat code)
  const applyPreset = useCallback((preset: Preset) => {
    setMode(preset.mode);
    setHtf(preset.htf);
    setLtf(preset.ltf);
    setMinDecline(preset.minDecline);
    setMinMonths(preset.minMonths);
    setMinRecovery(preset.minRecovery);
    setFibFilter(preset.fibFilter ?? "all");
    setVolFilter(preset.volFilter ?? "all");
    setMtfFilter(preset.mtfFilter ?? "all");
    setSectorFilter(preset.sectorFilter ?? "All");
    setQuadrantFilter(preset.quadrantFilter ?? "All");
  }, []);

  const passed = useMemo(() => results.filter((r) => r.passed), [results]);
  // Apply mode filters to passing candidates (uses debounced slider values)
  const modeFiltered = useMemo(() => {
    const mf = applyModeFilters(passed, mode);
    return mf.filter(
      (c) =>
        c.declinePct >= debouncedDecline &&
        c.monthsDecline >= debouncedMonths &&
        c.recoveryPct >= debouncedRecovery &&
        // Fib zone filter
        (fibFilter === "all" ||
          (fibFilter === "golden" && c.fibAnalysis?.withinGoldenZone) ||
          (fibFilter === "deep" && c.fibAnalysis != null && c.fibAnalysis.retracementDepth >= 0.618) ||
          (fibFilter === "shallow" && c.fibAnalysis != null && c.fibAnalysis.retracementDepth < 0.382)) &&
        // Volume filter
        (volFilter === "all" ||
          (volFilter === "expanding" && c.volumeAnalysis?.volumeTrend === "expanding") ||
          (volFilter === "contracting" && c.volumeAnalysis?.volumeTrend === "contracting")) &&
        // MTF alignment filter
        (mtfFilter === "all" ||
          (mtfFilter === "confirmed" && c.mtfConfirmation?.alignment === "confirmed") ||
          (mtfFilter === "conflicting" && c.mtfConfirmation?.alignment === "conflicting"))
    );
  }, [passed, mode, debouncedDecline, debouncedMonths, debouncedRecovery, fibFilter, volFilter, mtfFilter]);

  // Sort
  const sorted = useMemo(() => [...modeFiltered].sort((a, b) => {
    // Primary: wave position matches first
    const aMatch = a.wavePositionMatch ? 1 : 0;
    const bMatch = b.wavePositionMatch ? 1 : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    // Secondary: user-selected sort
    switch (sortBy) {
      case "score": return b.enhancedNormalized - a.enhancedNormalized;
      case "decline": return b.declinePct - a.declinePct;
      case "recovery": return b.recoveryPct - a.recoveryPct;
      case "sector": return (a.sector ?? "").localeCompare(b.sector ?? "");
      case "confidence": {
        const tierOrder = { high: 0, probable: 1, speculative: 2 };
        return tierOrder[a.confidenceTier] - tierOrder[b.confidenceTier];
      }
      default: return 0;
    }
  }), [modeFiltered, sortBy]);

  const waveMatchCount = useMemo(() => sorted.filter((c) => c.wavePositionMatch).length, [sorted]);

  // Group
  const grouped = useMemo(() => groupCandidates(sorted, groupBy), [sorted, groupBy]);

  // Summary stats (memoized to avoid recomputation on every render)
  const summaryStats = useMemo(() => ({
    avgDecline: (modeFiltered.reduce((s, r) => s + r.declinePct, 0) / (modeFiltered.length || 1)).toFixed(1),
    avgDuration: (modeFiltered.reduce((s, r) => s + r.monthsDecline, 0) / (modeFiltered.length || 1)).toFixed(0),
    avgRecovery: (modeFiltered.reduce((s, r) => s + r.recoveryPct, 0) / (modeFiltered.length || 1)).toFixed(1),
  }), [modeFiltered]);

  const cancelScan = useCallback(() => {
    scanAbort.current?.abort();
    scanAbort.current = null;
    setScanning(false);
    setProgress("");
  }, []);

  // --- Single Ticker Search ---
  const runTickerSearch = useCallback(async () => {
    const ticker = tickerSearch.trim().toUpperCase();
    if (!ticker) return;

    tickerAbort.current?.abort();
    const controller = new AbortController();
    tickerAbort.current = controller;
    const signal = controller.signal;

    setTickerSearching(true);
    setTickerResult(null);
    setTickerLabel(null);
    setTickerError(null);

    try {
      // Fetch quote with MTF daily data for single-ticker search
      const res = await fetch(
        `/api/quote?ticker=${encodeURIComponent(ticker)}&detail=1&mtf=1`,
        { signal }
      );
      if (!res.ok) {
        if (!signal.aborted) {
          setTickerError(res.status === 404 ? `Ticker "${ticker}" not found` : `Failed to fetch data for "${ticker}"`);
          setTickerSearching(false);
        }
        return;
      }
      const data = await res.json();
      if (data.error || !data.ath) {
        if (!signal.aborted) {
          setTickerError(data.error ?? `No price data available for "${ticker}"`);
          setTickerSearching(false);
        }
        return;
      }

      // Score it
      const quote: EnrichedQuoteInput = {
        ticker,
        name: ticker,
        ath: data.ath,
        low: data.low,
        current: data.current,
        athYear: data.athYear,
        lowYear: data.lowYear,
        series: data.series,
        athIdx: data.athIdx,
        lowIdx: data.lowIdx,
        trueAth: data.trueAth,
        trueAthYear: data.trueAthYear,
        trueLow: data.trueLow,
        trueLowYear: data.trueLowYear,
        preAthLow: data.preAthLow,
        preAthLowYear: data.preAthLowYear,
        dailySeries: data.dailySeries as PriceSeries | undefined,
      };

      const scored = scoreBatchEnhanced([quote], {
        minDecline: 0,
        minDuration: 0,
        minRecovery: 0,
        mode,
      });

      if (scored.length > 0) {
        // Force passed=true so the card renders regardless of filters
        const candidate = { ...scored[0], passed: true };
        setTickerResult(candidate);

        // Try to get a label
        if (signal.aborted) return;
        try {
          const labelRes = await fetch("/api/label", {
            method: "POST",
            signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              candidates: [{
                ticker: candidate.ticker,
                ath: candidate.ath,
                low: candidate.low,
                current: candidate.current,
                declinePct: candidate.declinePct,
                monthsDecline: candidate.monthsDecline,
                recoveryPct: candidate.recoveryPct,
                fibZone: candidate.fibAnalysis?.depthLabel,
                volumeTrend: candidate.volumeAnalysis?.volumeTrend,
                swingCount: candidate.structureAnalysis?.swingCount,
                structure: candidate.structureAnalysis?.classification,
                scannerMode: mode,
              }],
              htf,
              ltf,
            }),
          });
          const labelData = await labelRes.json();
          if (labelData.billing) {
            setApiKeyMissing(true);
          } else if (labelData.labels?.[ticker]) {
            setTickerLabel(labelData.labels[ticker]);
          }
        } catch {
          // Label is non-critical
        }
      } else {
        setTickerError(`Could not score "${ticker}"`);
      }
    } catch (err) {
      if (!signal.aborted) {
        setTickerError(`Failed to analyze "${ticker}"`);
      }
    }
    if (!signal.aborted) setTickerSearching(false);
  }, [tickerSearch, mode, htf, ltf]);

  // --- Scan ---
  const runScan = useCallback(async () => {
    // Abort any previous scan
    scanAbort.current?.abort();
    const controller = new AbortController();
    scanAbort.current = controller;
    const signal = controller.signal;

    setScanning(true);
    setResults([]);
    setLabels({});
    setScannedCount(0);

    // Resolve tickers from preset or custom universe
    let tickers: { symbol: string; name: string; sector?: string }[];
    if (universe.startsWith("custom:")) {
      const customId = universe.replace("custom:", "");
      const customs = loadCustomUniverses();
      const custom = customs.find((u) => u.id === customId);
      if (!custom) {
        setProgress("Custom universe not found.");
        setScanning(false);
        return;
      }
      tickers = custom.tickers.map((t) => ({ symbol: t, name: t }));
    } else {
      tickers = UNIVERSES[universe as UniverseKey] ?? [];
    }

    // Pre-scan sector filter
    if (sectorFilter !== "All") {
      tickers = tickers.filter((t) => {
        // Use coarse sector from universe data, or fall back to fine-grained lookup
        return t.sector === sectorFilter || (!t.sector && getSectorForTicker(t.symbol) === sectorFilter);
      });
    }

    // Pre-scan quadrant filter
    if (quadrantFilter !== "All" && sectorQuadrantMap) {
      // Build allowed set from both coarse (for universe tickers with .sector)
      // and fine (for Full universe tickers without .sector)
      const allowedCoarse = new Set(
        Object.entries(sectorQuadrantMap.coarse)
          .filter(([, q]) => q === quadrantFilter)
          .map(([s]) => s)
      );
      const allowedFine = new Set(
        Object.entries(sectorQuadrantMap.fine)
          .filter(([, q]) => q === quadrantFilter)
          .map(([s]) => s)
      );
      tickers = tickers.filter((t) => {
        if (t.sector) return allowedCoarse.has(t.sector);
        // Full universe — look up fine-grained sector
        const fineSector = getSectorForTicker(t.symbol);
        return fineSector && allowedFine.has(fineSector);
      });
    }

    const total = tickers.length;
    setTotalCount(total);
    const quotes: EnrichedQuoteInput[] = [];
    let fetchFailures = 0;
    let batchesSinceLastUpdate = 0;

    for (let i = 0; i < total; i += BATCH_SIZE) {
      if (signal.aborted) break;
      const batch = tickers.slice(i, i + BATCH_SIZE);
      const fetched = Math.min(i + BATCH_SIZE, total);
      const failRate = fetched > 0 ? fetchFailures / fetched : 0;
      const failWarning = failRate > 0.25 ? ` \u26a0 ${Math.round(failRate * 100)}% failing` : "";
      setProgress(`Fetching ${fetched}/${total}...${failWarning}`);
      setScannedCount(fetched);

      const settled = await Promise.allSettled(
        batch.map(async (t) => {
          const res = await fetch(
            `/api/quote?ticker=${encodeURIComponent(t.symbol)}&detail=1`,
            { signal }
          );
          if (!res.ok) return null;
          const data = await res.json();
          if (data.error) return null;
          return {
            ticker: t.symbol,
            name: t.name,
            sector: t.sector,
            ath: data.ath,
            low: data.low,
            current: data.current,
            athYear: data.athYear,
            lowYear: data.lowYear,
            series: data.series as PriceSeries | undefined,
            athIdx: data.athIdx as number | undefined,
            lowIdx: data.lowIdx as number | undefined,
            trueAth: data.trueAth as number | undefined,
            trueAthYear: data.trueAthYear as number | undefined,
            trueLow: data.trueLow as number | undefined,
            trueLowYear: data.trueLowYear as number | undefined,
            preAthLow: data.preAthLow as number | undefined,
            preAthLowYear: data.preAthLowYear as number | undefined,
          } as EnrichedQuoteInput;
        })
      );

      for (const r of settled) {
        if (r.status === "fulfilled" && r.value) {
          quotes.push(r.value);
        } else {
          fetchFailures++;
        }
      }

      // Show partial results every 3 batches (30 tickers)
      batchesSinceLastUpdate++;
      if (batchesSinceLastUpdate >= 3 && quotes.length > 0) {
        batchesSinceLastUpdate = 0;
        const partial = scoreBatchEnhanced(quotes, {
          minDecline,
          minDuration: minMonths,
          minRecovery,
          mode,
        });
        setResults(partial);
      }

      if (i + BATCH_SIZE < total) {
        await new Promise((r) => setTimeout(r, BATCH_DELAY));
      }
    }

    if (!quotes.length) {
      setProgress("No data returned. Yahoo may be down — try again later.");
      setScanning(false);
      return;
    }

    setProgress("Analyzing & scoring...");
    let scored = scoreBatchEnhanced(quotes, {
      minDecline,
      minDuration: minMonths,
      minRecovery,
      mode,
    });

    setResults(scored);
    const passingCandidates = scored.filter((s) => s.passed);
    const modeFilteredCandidates = applyModeFilters(passingCandidates, mode);

    // MTF confirmation for top 10 candidates (saves API calls)
    const topForMtf = modeFilteredCandidates
      .filter((c) => c.waveCount && c.series)
      .slice(0, 10);

    if (topForMtf.length > 0) {
      setProgress(`Running multi-timeframe confirmation for top ${topForMtf.length}...`);
      const mtfUpdates = new Map<string, Partial<EnhancedScoredCandidate>>();
      await Promise.allSettled(
        topForMtf.map(async (c) => {
          try {
            const mtfRes = await fetch(
              `/api/quote?ticker=${encodeURIComponent(c.ticker)}&detail=1&mtf=1`,
              { signal }
            );
            if (mtfRes.ok) {
              const mtfData = await mtfRes.json();
              if (mtfData.dailySeries && c.waveCount) {
                const dailySeries = mtfData.dailySeries as PriceSeries;
                let dAthIdx = 0, dLowIdx = 0, dMax = -Infinity, dMin = Infinity;
                for (let i = 0; i < dailySeries.high.length; i++) {
                  if (dailySeries.high[i] > dMax) { dMax = dailySeries.high[i]; dAthIdx = i; }
                }
                for (let i = dAthIdx; i < dailySeries.low.length; i++) {
                  if (dailySeries.low[i] < dMin) { dMin = dailySeries.low[i]; dLowIdx = i; }
                }
                const update: Partial<EnhancedScoredCandidate> = {
                  mtfConfirmation: confirmMultiTimeframe(c.waveCount, dailySeries, dAthIdx, dLowIdx),
                };
                let dMicroLowIdx = dLowIdx;
                if (dAthIdx >= dailySeries.high.length * 0.85) {
                  let gMin = Infinity;
                  for (let i = 0; i < dailySeries.low.length; i++) {
                    if (dailySeries.low[i] < gMin) { gMin = dailySeries.low[i]; dMicroLowIdx = i; }
                  }
                }
                const dailyCount = countWaves(dailySeries, dAthIdx, dMicroLowIdx, "intermediate");
                if (dailyCount) {
                  update.dailyWaveCount = dailyCount;
                  update.dailySeries = dailySeries;
                }
                mtfUpdates.set(c.ticker, update);
              }
            }
          } catch {
            // MTF is non-critical
          }
        })
      );
      // Update results immutably to trigger re-render
      const mtfScored = scored.map((s) => {
        const u = mtfUpdates.get(s.ticker);
        return u ? { ...s, ...u } : s;
      });
      setResults(mtfScored);
      // Re-assign for caching below (scored is const, so use Object.assign pattern)
      scored = mtfScored;
    }

    // Label top candidates only (token gate: top N above min score)
    const labelCandidates = modeFilteredCandidates
      .filter((c) => c.enhancedNormalized >= LABEL_MIN_SCORE)
      .slice(0, LABEL_TOP_N);

    if (labelCandidates.length > 0) {
      const skipped = modeFilteredCandidates.length - labelCandidates.length;
      setProgress(
        `${modeFilteredCandidates.length} candidates found. Labeling top ${labelCandidates.length}...` +
        (skipped > 0 ? ` (${skipped} below 65% skipped)` : "")
      );
      setLabeling(true);

      try {
        const labelRes = await fetch("/api/label", {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            candidates: labelCandidates.map((c) => ({
              ticker: c.ticker,
              ath: c.ath,
              low: c.low,
              current: c.current,
              declinePct: c.declinePct,
              monthsDecline: c.monthsDecline,
              recoveryPct: c.recoveryPct,
              fibZone: c.fibAnalysis?.depthLabel,
              volumeTrend: c.volumeAnalysis?.volumeTrend,
              swingCount: c.structureAnalysis?.swingCount,
              structure: c.structureAnalysis?.classification,
              scannerMode: mode,
            })),
            htf,
            ltf,
          }),
        });

        const labelData = await labelRes.json();
        if (labelData.billing || labelData.error?.includes("ANTHROPIC_API_KEY")) {
          setApiKeyMissing(true);
        } else {
          setLabels(labelData.labels ?? {});
        }
      } catch {
        // Labels are non-critical
      }
      setLabeling(false);
    }

    if (signal.aborted) return;

    // Record signals to Supabase for ALL modes (fire-and-forget)
    // This ensures accuracy tracking covers wave2, wave4, wave5, and breakout
    const today = new Date().toISOString().slice(0, 10);
    const allModes: ScannerMode[] = ["wave2", "wave4", "wave5", "breakout"];
    for (const m of allModes) {
      const filtered = m === mode
        ? modeFilteredCandidates
        : applyModeFilters(passingCandidates, m);
      const signalsForMode = filtered
        .filter((c) => c.enhancedNormalized >= 0.5)
        .slice(0, 50)
        .map((c) => {
          const ath = c.trueAth ?? c.ath;
          const fwd = computeForwardTargets(ath, c.low, c.current);
          // Direction-aware target ordering:
          // Bullish modes → extensions first (upside targets)
          // Bearish wave5 → support first (downside targets)
          const allTargets = m === "wave5"
            ? [...fwd.support, ...fwd.extensions]
            : [...fwd.extensions, ...fwd.support];
          return {
            scanner: "ew" as const,
            ticker: c.ticker,
            signal_date: today,
            price_at_signal: c.current,
            mode: m,
            signal_strength: c.confidenceTier,
            score: c.enhancedNormalized,
            target1: allTargets[0]?.price,
            target2: allTargets[1]?.price,
            target3: allTargets[2]?.price,
            // Direction-aware invalidation:
            // Bullish → below low (support break), Bearish → above ATH (continued rally)
            invalidation: m === "wave5"
              ? Math.round((c.trueAth ?? c.ath) * 1.05 * 100) / 100
              : Math.round(c.low * 0.95 * 100) / 100,
          };
        });
      if (signalsForMode.length > 0) {
        recordSignals(signalsForMode);
      }
    }

    // Cache results for quick reload
    saveToCache("ew-scan-v1", scored);

    setProgress("");
    setScanning(false);
  }, [universe, htf, ltf, minDecline, minMonths, minRecovery, mode, sectorFilter, quadrantFilter, sectorQuadrantMap]);

  // --- Deep Analysis ---
  const runDeep = useCallback(
    async (candidate: EnhancedScoredCandidate) => {
      deepAbort.current?.abort();
      const controller = new AbortController();
      deepAbort.current = controller;

      setDeepTicker(candidate.ticker);
      setDeepCandidate(candidate);
      setDeepAnalysis("");
      setDeepStructured(null);
      setDeepLoading(true);
      setDeepTab("analysis");
      setDeepPhase("Fetching context...");

      try {
        setDeepPhase("Running analysis...");
        const res = await fetch("/api/deep", {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ticker: candidate.ticker,
            name: candidate.name,
            ath: candidate.ath,
            athDate: String(candidate.athYear),
            low: candidate.low,
            lowDate: String(candidate.lowYear),
            current: candidate.current,
            declinePct: candidate.declinePct,
            durationMonths: candidate.monthsDecline,
            recoveryPct: candidate.recoveryPct,
            score: candidate.enhancedScore,
            label: labels[candidate.ticker],
            htf,
            ltf,
            weeklyCloses: candidate.series?.close,
            fibZone: candidate.fibAnalysis?.depthLabel,
            fibDepth: candidate.fibAnalysis
              ? candidate.fibAnalysis.retracementDepth * 100
              : undefined,
            goldenZone: candidate.fibAnalysis?.withinGoldenZone,
            volumeTrend: candidate.volumeAnalysis?.volumeTrend,
            structure: candidate.structureAnalysis?.classification,
            swingCount: candidate.structureAnalysis?.swingCount,
            momentumScore: candidate.momentumAnalysis?.score,
            scannerMode: mode,
            // Structural fallback for stocks at/near ATH
            trueAth: candidate.trueAth,
            trueAthDate: candidate.trueAthYear ? String(candidate.trueAthYear) : undefined,
            trueLow: candidate.trueLow,
            trueLowDate: candidate.trueLowYear ? String(candidate.trueLowYear) : undefined,
            // Pre-ATH impulse start for Fibonacci context
            preAthLow: candidate.preAthLow,
            preAthLowYear: candidate.preAthLowYear ? String(candidate.preAthLowYear) : undefined,
            // V3 wave count data — send actual prices and dates
            waveCountValid: candidate.waveCount?.isValid,
            waveCountScore: candidate.waveCount?.score,
            waveCountPosition: candidate.waveCount?.position,
            waveCountViolations: candidate.waveCount?.violations,
            waveLabels: candidate.waveCount?.waves.map((w) => w.label).join("-"),
            wavePoints: candidate.waveCount?.waves.map((w) => ({
              label: w.label,
              price: w.price,
              date: w.timestamp && candidate.series
                ? new Date(w.timestamp * 1000).toISOString().slice(0, 10)
                : candidate.series && w.index >= 0 && w.index < candidate.series.timestamps.length
                  ? new Date(candidate.series.timestamps[w.index] * 1000).toISOString().slice(0, 10)
                  : "unknown",
              type: w.type,
            })),
            alternatePosition: candidate.waveCount?.alternateCount?.position,
            waveTargets: (() => {
              if (!candidate.waveCount) return undefined;
              const info = getWaveStatusInfo(candidate.waveCount, candidate.current);
              const targets = info.targets.length > 0 ? info.targets : undefined;
              // Replace stale targets (all below current price) with forward recovery targets
              if (targets && targets.every(t => t.price < candidate.current)) {
                const ath = candidate.trueAth ?? candidate.ath;
                const fwd = computeForwardTargets(ath, candidate.low, candidate.current);
                const forwardTargets = [...fwd.support, ...fwd.extensions];
                return forwardTargets.length > 0 ? forwardTargets : targets;
              }
              return targets;
            })(),
            waveStartPrice: candidate.waveCount?.waveStart?.price,
            // Micro (daily) wave count
            microWavePoints: candidate.dailyWaveCount?.waves.map((w) => ({
              label: w.label,
              price: w.price,
              date: w.timestamp && candidate.dailySeries
                ? new Date(w.timestamp * 1000).toISOString().slice(0, 10)
                : candidate.dailySeries && w.index >= 0 && w.index < candidate.dailySeries.timestamps.length
                  ? new Date(candidate.dailySeries.timestamps[w.index] * 1000).toISOString().slice(0, 10)
                  : "unknown",
              type: w.type,
            })),
            microWavePosition: candidate.dailyWaveCount?.position,
            microWaveTargets: (() => {
              if (!candidate.dailyWaveCount) return undefined;
              const info = getWaveStatusInfo(candidate.dailyWaveCount, candidate.current);
              const targets = info.targets.length > 0 ? info.targets : undefined;
              if (targets && targets.every(t => t.price < candidate.current)) {
                const ath = candidate.trueAth ?? candidate.ath;
                const fwd = computeForwardTargets(ath, candidate.low, candidate.current);
                const forwardTargets = [...fwd.support, ...fwd.extensions];
                return forwardTargets.length > 0 ? forwardTargets : targets;
              }
              return targets;
            })(),
            microWaveStartPrice: candidate.dailyWaveCount?.waveStart?.price,
            // Alternate wave count
            alternateWavePoints: candidate.waveCount?.alternateCount?.waves.map((w) => ({
              label: w.label,
              price: w.price,
              date: w.timestamp && candidate.series
                ? new Date(w.timestamp * 1000).toISOString().slice(0, 10)
                : candidate.series && w.index >= 0 && w.index < candidate.series.timestamps.length
                  ? new Date(candidate.series.timestamps[w.index] * 1000).toISOString().slice(0, 10)
                  : "unknown",
              type: w.type,
            })),
            alternateWaveTargets: (() => {
              if (!candidate.waveCount?.alternateCount) return undefined;
              const info = getWaveStatusInfo(candidate.waveCount.alternateCount, candidate.current);
              const targets = info.targets.length > 0 ? info.targets : undefined;
              if (targets && targets.every(t => t.price < candidate.current)) {
                const ath = candidate.trueAth ?? candidate.ath;
                const fwd = computeForwardTargets(ath, candidate.low, candidate.current);
                const forwardTargets = [...fwd.support, ...fwd.extensions];
                return forwardTargets.length > 0 ? forwardTargets : targets;
              }
              return targets;
            })(),
            alternateWaveStartPrice: candidate.waveCount?.alternateCount?.waveStart?.price,
            fibExtensions: candidate.fibAnalysis?.extensions,
            confluenceZones: candidate.fibAnalysis?.confluenceZones,
          }),
        });

        setDeepPhase("Parsing response...");
        const data = await res.json();
        if (data.billing) {
          setDeepAnalysis("Error: AI analysis is temporarily unavailable — API credits need to be replenished. Scanning and scoring still work without AI.");
        } else if (!res.ok) {
          setDeepAnalysis(`Error: ${data.error ?? data.analysis ?? "Analysis unavailable."}`);
        } else {
          setDeepAnalysis(data.analysis ?? "No analysis returned.");
          if (data.structured) {
            setDeepStructured(data.structured as DeepAnalysisResult);
          }
        }
      } catch {
        setDeepAnalysis("Error: Failed to generate analysis. Please try again.");
      }
      setDeepLoading(false);
    },
    [htf, ltf, labels, mode]
  );

  // --- Save Scan ---
  const showFeedback = useCallback((msg: string) => {
    setActionFeedback(msg);
    setTimeout(() => setActionFeedback(null), 2000);
  }, []);

  const handleSave = useCallback(() => {
    const name = `${getModeConfig(mode).shortLabel} - ${universe} - ${new Date().toLocaleDateString()}`;
    saveScan(name, mode, universe, {
      minDecline, minMonths, minRecovery,
      ...(fibFilter !== "all" && { fibFilter }),
      ...(volFilter !== "all" && { volFilter }),
      ...(mtfFilter !== "all" && { mtfFilter }),
      ...(sectorFilter !== "All" && { sectorFilter }),
      ...(quadrantFilter !== "All" && { quadrantFilter }),
    }, modeFiltered, labels, { htf, ltf });
    setSavedScans(loadScans());
    showFeedback("Scan saved");
  }, [mode, universe, minDecline, minMonths, minRecovery, fibFilter, volFilter, mtfFilter, sectorFilter, quadrantFilter, htf, ltf, modeFiltered, labels, showFeedback]);

  const handleLoadScan = useCallback((scan: SavedScan) => {
    setMode(scan.mode);
    setUniverse(scan.universe as UniverseKey);
    setHtf(scan.htf ?? "Monthly");
    setLtf(scan.ltf ?? "Daily");
    setMinDecline(scan.filters.minDecline);
    setMinMonths(scan.filters.minMonths);
    setMinRecovery(scan.filters.minRecovery);
    setFibFilter((scan.filters.fibFilter as FibFilterValue) ?? "all");
    setVolFilter((scan.filters.volFilter as VolFilterValue) ?? "all");
    setMtfFilter((scan.filters.mtfFilter as MtfFilterValue) ?? "all");
    setSectorFilter(scan.filters.sectorFilter ?? "All");
    setQuadrantFilter(scan.filters.quadrantFilter ?? "All");
    // Restore candidates (without series data)
    const restored = scan.candidates.map((c) => ({
      ...c,
      series: undefined,
    })) as EnhancedScoredCandidate[];
    setResults(restored);
    setLabels(scan.labels);
    setShowSaved(false);
  }, []);

  const handleDeleteScan = useCallback((id: string) => {
    if (!confirm("Delete this saved scan?")) return;
    deleteScan(id);
    setSavedScans(loadScans());
  }, []);

  // --- Helpers (defined outside component, see below) ---

  return (
    <div className="space-y-6">
      {/* API key warning */}
      {apiKeyMissing && (
        <div className="flex items-center gap-3 rounded-lg border border-yellow-500/30 bg-yellow-500/10 px-4 py-3">
          <AlertTriangle className="h-5 w-5 shrink-0 text-yellow-400" />
          <div className="text-sm">
            <p className="font-medium text-yellow-400">AI features unavailable</p>
            <p className="text-yellow-400/70">
              AI wave labeling and deep analysis are temporarily disabled (API key missing or credits exhausted). Scanning and scoring still work.
            </p>
          </div>
          <button onClick={() => setApiKeyMissing(false)} className="ml-auto shrink-0 p-1 text-yellow-400/50 hover:text-yellow-400">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Subtitle */}
      <p className="text-[#a0a0a0]">
        Algorithmic wave counting, Fibonacci analysis, and AI-powered deep analysis across 180+ stocks.
      </p>

      <div className="flex flex-col gap-6 lg:flex-row">
        {/* ── Left Panel ── */}
        <aside className="w-full shrink-0 space-y-3 lg:w-72">
          {/* Scanner Mode Tabs */}
          <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a]">
            <button
              onClick={() => toggleSection("mode")}
              className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium uppercase tracking-wider text-[#a0a0a0]"
            >
              <span>Scanner Mode</span>
              <ChevronRight className={`h-3.5 w-3.5 transition-transform ${collapsed.has("mode") ? "" : "rotate-90"}`} />
            </button>
            {!collapsed.has("mode") && (
              <div className="border-t border-[#2a2a2a] px-4 pb-4 pt-3">
                <Tabs.Root value={mode} onValueChange={(v) => handleModeChange(v as ScannerMode)}>
                  <Tabs.List className="grid grid-cols-2 gap-2">
                    {SCANNER_MODES.map((m) => (
                      <Tabs.Trigger
                        key={m.key}
                        value={m.key}
                        className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                          mode === m.key
                            ? "bg-[#185FA5]/30 text-[#5ba3e6] ring-1 ring-[#185FA5]"
                            : "bg-[#262626] text-[#a0a0a0] hover:text-white"
                        }`}
                      >
                        {m.shortLabel}
                      </Tabs.Trigger>
                    ))}
                  </Tabs.List>
                </Tabs.Root>
                <p className="mt-2 text-[10px] leading-tight text-[#666]">
                  {modeConfig.description}
                </p>
              </div>
            )}
          </div>

          {/* Presets */}
          <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a]">
            <button
              onClick={() => toggleSection("presets")}
              className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium uppercase tracking-wider text-[#a0a0a0]"
            >
              <span>Quick Presets</span>
              <ChevronRight className={`h-3.5 w-3.5 transition-transform ${collapsed.has("presets") ? "" : "rotate-90"}`} />
            </button>
            {!collapsed.has("presets") && (
              <div className="border-t border-[#2a2a2a] px-4 pb-3 pt-2">
                <div className="space-y-1.5">
                  {PRESETS.map((p) => (
                    <button
                      key={p.name}
                      onClick={() => applyPreset(p)}
                      className="group flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-[#262626]"
                    >
                      <ChevronRight className="mt-0.5 h-3 w-3 shrink-0 text-[#555] transition-colors group-hover:text-[#5ba3e6]" />
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-[#e6e6e6] group-hover:text-[#5ba3e6]">
                          {p.shortName}
                        </p>
                        <p className="text-[10px] leading-tight text-[#555] group-hover:text-[#888]">
                          {p.description}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* HTF + LTF (combined) */}
          <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a]">
            <button
              onClick={() => toggleSection("timeframes")}
              className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium uppercase tracking-wider text-[#a0a0a0]"
            >
              <span>Timeframes <span className="normal-case text-[#666]">({htf}/{ltf})</span></span>
              <ChevronRight className={`h-3.5 w-3.5 transition-transform ${collapsed.has("timeframes") ? "" : "rotate-90"}`} />
            </button>
            {!collapsed.has("timeframes") && (
              <div className="space-y-4 border-t border-[#2a2a2a] px-4 pb-4 pt-3">
                <div>
                  <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-wider text-[#666]">
                    HTF (Primary)
                  </label>
                  <div className="flex gap-2">
                    {HTF_OPTIONS.map((o) => (
                      <button
                        key={o}
                        onClick={() => setHtf(o)}
                        className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                          htf === o
                            ? "bg-[#185FA5]/30 text-[#5ba3e6] ring-1 ring-[#185FA5]"
                            : "bg-[#262626] text-[#a0a0a0] hover:text-white"
                        }`}
                      >
                        {o}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-wider text-[#666]">
                    LTF (Sub-wave)
                  </label>
                  <div className="flex gap-2">
                    {LTF_OPTIONS.map((o) => (
                      <button
                        key={o}
                        onClick={() => setLtf(o)}
                        className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                          ltf === o
                            ? "bg-[#185FA5]/30 text-[#5ba3e6] ring-1 ring-[#185FA5]"
                            : "bg-[#262626] text-[#a0a0a0] hover:text-white"
                        }`}
                      >
                        {o}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Universe */}
          <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a]">
            <button
              onClick={() => toggleSection("universe")}
              className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium uppercase tracking-wider text-[#a0a0a0]"
            >
              <span>Universe <span className="normal-case text-[#666]">({universe.startsWith("custom:") ? universe.replace("custom:", "") : universe})</span></span>
              <ChevronRight className={`h-3.5 w-3.5 transition-transform ${collapsed.has("universe") ? "" : "rotate-90"}`} />
            </button>
            {!collapsed.has("universe") && (
              <div className="border-t border-[#2a2a2a] px-4 pb-4 pt-3">
                <select
                  value={universe}
                  onChange={(e) => {
                    if (e.target.value === "__custom__") {
                      setShowUniverseBuilder(true);
                    } else {
                      setUniverse(e.target.value);
                    }
                  }}
                  className="w-full rounded-md border border-[#2a2a2a] bg-[#262626] px-3 py-2 text-sm text-[#e6e6e6]"
                >
                  {UNIVERSE_KEYS.map((k) => (
                    <option key={k} value={k}>
                      {k} ({UNIVERSES[k].length})
                    </option>
                  ))}
                  {customUniverses.map((u) => (
                    <option key={u.id} value={`custom:${u.id}`}>
                      {u.name} ({u.tickers.length})
                    </option>
                  ))}
                  <option value="__custom__">+ Custom...</option>
                </select>
              </div>
            )}
          </div>

          {/* Sliders / Filters */}
          <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a]">
            <button
              onClick={() => toggleSection("filters")}
              className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium uppercase tracking-wider text-[#a0a0a0]"
            >
              <span>Filters <span className="normal-case text-[#666]">({minDecline}%/{minMonths}mo/{minRecovery}%{[fibFilter !== "all" && "Fib", volFilter !== "all" && "Vol", mtfFilter !== "all" && "MTF", sectorFilter !== "All" && "Sector", quadrantFilter !== "All" && "Quad"].filter(Boolean).length > 0 ? ` + ${[fibFilter !== "all" && "Fib", volFilter !== "all" && "Vol", mtfFilter !== "all" && "MTF", sectorFilter !== "All" && "Sector", quadrantFilter !== "All" && "Quad"].filter(Boolean).join("+")}` : ""})</span></span>
              <ChevronRight className={`h-3.5 w-3.5 transition-transform ${collapsed.has("filters") ? "" : "rotate-90"}`} />
            </button>
            {!collapsed.has("filters") && (
              <div className="space-y-4 border-t border-[#2a2a2a] px-4 pb-4 pt-3">
                <div>
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="text-[#a0a0a0]">Min Decline %</span>
                    <span className="font-mono text-[#5ba3e6]">{minDecline}%</span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={80}
                    value={minDecline}
                    onChange={(e) => setMinDecline(Number(e.target.value))}
                    className="ew-slider w-full"
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="text-[#a0a0a0]">Min Duration</span>
                    <span className="font-mono text-[#5ba3e6]">{minMonths}mo</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={36}
                    value={minMonths}
                    onChange={(e) => setMinMonths(Number(e.target.value))}
                    className="ew-slider w-full"
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="text-[#a0a0a0]">Min Recovery %</span>
                    <span className="font-mono text-[#5ba3e6]">{minRecovery}%</span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={200}
                    value={minRecovery}
                    onChange={(e) => setMinRecovery(Number(e.target.value))}
                    className="ew-slider w-full"
                  />
                </div>
                {/* Advanced filters */}
                <div className="border-t border-[#2a2a2a] pt-3 mt-1">
                  <p className="mb-2 text-[10px] font-medium uppercase tracking-wider text-[#666]">Advanced</p>
                  <div className="space-y-2.5">
                    <div>
                      <div className="mb-1 flex items-center justify-between text-sm">
                        <span className="text-[#a0a0a0]">Fib Zone</span>
                      </div>
                      <select
                        value={fibFilter}
                        onChange={(e) => setFibFilter(e.target.value as FibFilterValue)}
                        className="w-full rounded-md border border-[#2a2a2a] bg-[#262626] px-3 py-1.5 text-sm text-[#e6e6e6]"
                      >
                        <option value="all">All</option>
                        <option value="golden">Golden Zone (38.2-61.8%)</option>
                        <option value="deep">Deep (&ge;61.8%)</option>
                        <option value="shallow">Shallow (&lt;38.2%)</option>
                      </select>
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-sm">
                        <span className="text-[#a0a0a0]">Volume</span>
                      </div>
                      <select
                        value={volFilter}
                        onChange={(e) => setVolFilter(e.target.value as VolFilterValue)}
                        className="w-full rounded-md border border-[#2a2a2a] bg-[#262626] px-3 py-1.5 text-sm text-[#e6e6e6]"
                      >
                        <option value="all">All</option>
                        <option value="expanding">Expanding</option>
                        <option value="contracting">Contracting</option>
                      </select>
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-sm">
                        <span className="text-[#a0a0a0]">MTF Alignment</span>
                      </div>
                      <select
                        value={mtfFilter}
                        onChange={(e) => setMtfFilter(e.target.value as MtfFilterValue)}
                        className="w-full rounded-md border border-[#2a2a2a] bg-[#262626] px-3 py-1.5 text-sm text-[#e6e6e6]"
                      >
                        <option value="all">All</option>
                        <option value="confirmed">Confirmed</option>
                        <option value="conflicting">Conflicting</option>
                      </select>
                    </div>
                  </div>
                </div>
                {/* Pre-scan sector & quadrant filters */}
                <div className="border-t border-[#2a2a2a] pt-3 mt-1">
                  <p className="mb-2 text-[10px] font-medium uppercase tracking-wider text-[#666]">Pre-Scan</p>
                  <div className="space-y-2.5">
                    <div>
                      <div className="mb-1 flex items-center justify-between text-sm">
                        <span className="text-[#a0a0a0]">Sector</span>
                      </div>
                      <select
                        value={sectorFilter}
                        onChange={(e) => setSectorFilter(e.target.value)}
                        className="w-full rounded-md border border-[#2a2a2a] bg-[#262626] px-3 py-1.5 text-sm text-[#e6e6e6]"
                      >
                        <option value="All">All Sectors</option>
                        <option value="Technology">Technology</option>
                        <option value="Consumer">Consumer</option>
                        <option value="Financials">Financials</option>
                        <option value="Healthcare">Healthcare</option>
                        <option value="Energy">Energy</option>
                        <option value="Industrials">Industrials</option>
                      </select>
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-sm">
                        <span className="text-[#a0a0a0]">RRG Quadrant</span>
                      </div>
                      <select
                        value={quadrantFilter}
                        onChange={(e) => setQuadrantFilter(e.target.value)}
                        className="w-full rounded-md border border-[#2a2a2a] bg-[#262626] px-3 py-1.5 text-sm text-[#e6e6e6]"
                      >
                        <option value="All">All Quadrants</option>
                        {RRG_QUADRANTS.map((q) => (
                          <option key={q} value={q}>{q}</option>
                        ))}
                      </select>
                      {!sectorQuadrantMap && (
                        <p className="mt-1 text-[10px] text-[#555]">
                          Visit /sectors to populate rotation data.
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <button
                  onClick={() => {
                    const defaults = getModeConfig(mode).defaults;
                    setMinDecline(defaults.minDecline);
                    setMinMonths(defaults.minMonths);
                    setMinRecovery(defaults.minRecovery);
                    setFibFilter("all");
                    setVolFilter("all");
                    setMtfFilter("all");
                    setSectorFilter("All");
                    setQuadrantFilter("All");
                  }}
                  className="w-full rounded-md border border-[#2a2a2a] px-3 py-1.5 text-xs text-[#666] hover:text-white hover:border-[#444] transition-colors mt-2"
                >
                  Reset Filters
                </button>
              </div>
            )}
          </div>

          {/* Sector Rotation */}
          <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a]">
            <button
              onClick={() => toggleSection("sector-rotation")}
              className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium uppercase tracking-wider text-[#a0a0a0]"
            >
              <span className="flex items-center gap-2">
                Sector Rotation
                {/* Read-only cache: this page never fetches /api/sector-rotation,
                    so without the age a 4h-old quadrant looks identical to a fresh one. */}
                <StalenessLabel cacheKey={SECTOR_ROTATION_CACHE_KEY} ttlMs={SECTOR_ROTATION_TTL_MS} />
              </span>
              <ChevronRight className={`h-3.5 w-3.5 transition-transform ${collapsed.has("sector-rotation") ? "" : "rotate-90"}`} />
            </button>
            {!collapsed.has("sector-rotation") && (
              <div className="border-t border-[#2a2a2a] px-4 pb-4 pt-3">
                {sectorRotation && sectorRotation.length > 0 ? (
                  <>
                    <div className="space-y-1">
                      {[...sectorRotation]
                        .sort((a, b) => {
                          const order: Record<string, number> = { LEADING: 0, IMPROVING: 1, WEAKENING: 2, LAGGING: 3 };
                          return (order[a.quadrant] ?? 4) - (order[b.quadrant] ?? 4);
                        })
                        .map((s) => {
                          const colors: Record<string, string> = {
                            LEADING: "bg-green-500/15 text-green-400 border-green-500/25",
                            IMPROVING: "bg-cyan-500/15 text-cyan-400 border-cyan-500/25",
                            WEAKENING: "bg-amber-500/15 text-amber-400 border-amber-500/25",
                            LAGGING: "bg-red-500/15 text-red-400 border-red-500/25",
                          };
                          return (
                            <div key={s.sector} className="flex items-center justify-between py-0.5">
                              <span className="text-[11px] text-[#a0a0a0] truncate">{s.sector}</span>
                              <span className={`rounded px-1.5 py-0.5 text-[9px] font-medium border ${colors[s.quadrant] ?? "bg-[#262626] text-[#666] border-[#333]"}`}>
                                {s.quadrant}
                              </span>
                            </div>
                          );
                        })}
                    </div>
                    <Link
                      href="/sectors"
                      className="mt-2 block text-center text-[10px] text-[#5ba3e6] hover:text-[#7bb8f0] transition-colors"
                    >
                      Full Sector Analysis →
                    </Link>
                  </>
                ) : (
                  <p className="text-[10px] text-[#555]">
                    No data. Visit{" "}
                    <Link href="/sectors" className="text-[#5ba3e6] hover:text-[#7bb8f0]">
                      /sectors
                    </Link>{" "}
                    to populate cache.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Scan Button */}
          {scanning ? (
            <button
              onClick={cancelScan}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-red-700"
            >
              <X className="h-4 w-4" />
              Cancel
            </button>
          ) : (
            <button
              onClick={runScan}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#185FA5] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#1a6dba]"
            >
              <Search className="h-4 w-4" />
              Scan
            </button>
          )}

          {scanning && totalCount > 0 ? (
            <ProgressBar
              current={scannedCount}
              total={totalCount}
              label={progress || undefined}
            />
          ) : progress ? (
            <p className="text-center text-xs text-[#a0a0a0]">{progress}</p>
          ) : null}

          {!scanning && results.length > 0 && (
            <StalenessLabel cacheKey="ew-scan-v1" ttlMs={30 * 60 * 1000} onRefresh={runScan} />
          )}

          {/* Saved Scans */}
          {savedScans.length > 0 && (
            <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] p-4">
              <button
                onClick={() => setShowSaved(!showSaved)}
                className="flex w-full items-center justify-between text-xs font-medium uppercase tracking-wider text-[#a0a0a0]"
              >
                <span className="flex items-center gap-1.5">
                  <FolderOpen className="h-3.5 w-3.5" />
                  Saved Scans ({savedScans.length})
                </span>
                <ChevronRight
                  className={`h-3.5 w-3.5 transition-transform ${showSaved ? "rotate-90" : ""}`}
                />
              </button>
              {showSaved && (
                <div className="mt-3 space-y-2">
                  {savedScans.map((scan) => (
                    <div
                      key={scan.id}
                      className="flex items-center justify-between rounded-md bg-[#262626] px-2.5 py-1.5"
                    >
                      <button
                        onClick={() => handleLoadScan(scan)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate text-xs text-[#e6e6e6]">{scan.name}</p>
                        <p className="text-[10px] text-[#666]">
                          {scan.candidateCount} results
                        </p>
                      </button>
                      <button
                        onClick={() => handleDeleteScan(scan.id)}
                        className="ml-2 shrink-0 p-1 text-[#666] hover:text-red-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Hit Rate Dashboard */}
          <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] p-4">
            <h3 className="text-xs font-medium uppercase tracking-wider text-[#a0a0a0] mb-2">Hit Rates</h3>
            <HitRateDashboard scanner="ew" mode={mode} />
          </div>
        </aside>

        {/* ── Right Panel ── */}
        <div className="flex-1 space-y-4">
          {/* Ticker Search */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#555]" />
              <input
                value={tickerSearch}
                onChange={(e) => setTickerSearch(e.target.value.toUpperCase())}
                onKeyDown={(e) => e.key === "Enter" && runTickerSearch()}
                placeholder="Search any ticker (e.g. AAPL, TSLA)..."
                className="w-full rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] py-2.5 pl-10 pr-3 text-sm text-white placeholder-[#555] transition-colors focus:border-[#185FA5] focus:outline-none"
              />
            </div>
            <button
              onClick={runTickerSearch}
              disabled={tickerSearching || !tickerSearch.trim()}
              className="flex items-center gap-1.5 rounded-lg bg-[#185FA5] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1a6dba] disabled:opacity-50"
            >
              {tickerSearching ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              Analyze
            </button>
          </div>

          {/* Ticker search error */}
          {tickerError && !tickerResult && (
            <div className="flex items-center justify-between rounded-lg border border-red-500/20 bg-red-500/5 px-4 py-3">
              <p className="text-sm text-red-400">{tickerError}</p>
              <button
                onClick={() => setTickerError(null)}
                className="shrink-0 rounded p-1 text-red-400/50 hover:text-red-400"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Ticker search result */}
          {tickerResult && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  Ticker Lookup: {tickerResult.ticker}
                </h3>
                <button
                  onClick={() => { setTickerResult(null); setTickerLabel(null); setTickerError(null); setTickerSearch(""); }}
                  className="rounded p-1 text-[#666] hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {viewMode === "compact" ? (
                <CompactTable
                  items={[tickerResult]}
                  labels={tickerLabel ? { [tickerResult.ticker]: tickerLabel } : {}}
                  labeling={tickerSearching}
                  scoreTextColor={scoreTextColor}
                  scoreBgColor={scoreBgColor}
                  confidenceBadge={confidenceBadge}
                  fmtYear={fmtYear}
                  runDeep={runDeep}
                  mode={mode}
                />
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  <CandidateCard
                    c={tickerResult}
                    idx={0}
                    labels={tickerLabel ? { [tickerResult.ticker]: tickerLabel } : {}}
                    labeling={tickerSearching}
                    minDecline={minDecline}
                    minMonths={minMonths}
                    minRecovery={minRecovery}
                    getDot={getDot}
                    dotCss={dotCss}
                    scoreTextColor={scoreTextColor}
                    scoreBgColor={scoreBgColor}
                    confidenceBadge={confidenceBadge}
                    fmtYear={fmtYear}
                    runDeep={runDeep}
                    mode={mode}
                  />
                </div>
              )}
            </div>
          )}

          {/* Export + Stats + Sort/Group bar */}
          {results.length > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-4 text-sm">
                  <span className="text-[#a0a0a0]">
                    <span className="font-bold text-white">{modeFiltered.length}</span> passed
                  </span>
                  <span className="text-[#a0a0a0]">
                    <span className="font-bold text-white">{results.length - modeFiltered.length}</span> filtered
                  </span>
                  {waveMatchCount > 0 && (
                    <span className="text-[#a0a0a0]">
                      <span className="font-bold text-purple-400">{waveMatchCount}</span> EW match
                    </span>
                  )}
                  {hitRates.length > 0 && (() => {
                    const r30 = hitRates.find((h) => h.period_days === 30);
                    if (!r30 || r30.total_signals < 5) return null;
                    return (
                      <span className="text-[#a0a0a0]" title={`Based on ${r30.total_signals} signals tracked over 30 days`}>
                        Hit rate: <span className="font-bold text-green-400">{Math.round(r30.hit_rate * 100)}%</span>
                        <span className="text-[#666] ml-1">(n={r30.total_signals})</span>
                      </span>
                    );
                  })()}
                  {labeling && (
                    <span className="flex items-center gap-1 text-[#5ba3e6]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Labeling...
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleSave}
                    className="flex items-center gap-1.5 rounded-md border border-[#2a2a2a] bg-[#1a1a1a] px-3 py-1.5 text-xs text-[#a0a0a0] transition-colors hover:text-white"
                    title="Save this scan"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Save
                  </button>
                  <button
                    onClick={() => { exportEnhancedToExcel(modeFiltered, labels, mode); showFeedback("Exported to Excel"); }}
                    className="flex items-center gap-1.5 rounded-md border border-[#2a2a2a] bg-[#1a1a1a] px-3 py-1.5 text-xs text-[#a0a0a0] transition-colors hover:text-white"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    Excel
                  </button>
                  <button
                    onClick={() => { exportEnhancedToCsv(modeFiltered, labels, mode); showFeedback("Exported to CSV"); }}
                    className="flex items-center gap-1.5 rounded-md border border-[#2a2a2a] bg-[#1a1a1a] px-3 py-1.5 text-xs text-[#a0a0a0] transition-colors hover:text-white"
                  >
                    <FileDown className="h-3.5 w-3.5" />
                    CSV
                  </button>
                  <button
                    onClick={() => setShowAlertConfig(true)}
                    className="flex items-center gap-1.5 rounded-md border border-[#2a2a2a] bg-[#1a1a1a] px-3 py-1.5 text-xs text-[#a0a0a0] transition-colors hover:text-white"
                    title="Send Telegram alert"
                  >
                    <Bell className="h-3.5 w-3.5" />
                    Alert
                  </button>
                  {actionFeedback && (
                    <span className="text-xs text-green-400 flex items-center gap-1">
                      <Check className="h-3 w-3" /> {actionFeedback}
                    </span>
                  )}
                </div>
              </div>

              {/* Sort + Group + View controls */}
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <ArrowUpDown className="h-3.5 w-3.5 text-[#666]" />
                  <Select.Root value={sortBy} onValueChange={(v) => setSortBy(v as SortKey)}>
                    <Select.Trigger className="inline-flex items-center gap-1 rounded-md border border-[#2a2a2a] bg-[#262626] px-2.5 py-1 text-xs text-[#a0a0a0]">
                      <Select.Value />
                    </Select.Trigger>
                    <Select.Portal>
                      <Select.Content className="rounded-md border border-[#2a2a2a] bg-[#1a1a1a] p-1 shadow-xl">
                        <Select.Viewport>
                          {(["score", "decline", "recovery", "sector", "confidence"] as SortKey[]).map((k) => (
                            <Select.Item
                              key={k}
                              value={k}
                              className="cursor-pointer rounded px-3 py-1.5 text-xs text-[#a0a0a0] outline-none hover:bg-[#262626] hover:text-white data-[highlighted]:bg-[#262626] data-[highlighted]:text-white"
                            >
                              <Select.ItemText>Sort: {k}</Select.ItemText>
                            </Select.Item>
                          ))}
                        </Select.Viewport>
                      </Select.Content>
                    </Select.Portal>
                  </Select.Root>
                </div>

                <div className="flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5 text-[#666]" />
                  <Select.Root value={groupBy} onValueChange={(v) => setGroupBy(v as GroupKey)}>
                    <Select.Trigger className="inline-flex items-center gap-1 rounded-md border border-[#2a2a2a] bg-[#262626] px-2.5 py-1 text-xs text-[#a0a0a0]">
                      <Select.Value />
                    </Select.Trigger>
                    <Select.Portal>
                      <Select.Content className="rounded-md border border-[#2a2a2a] bg-[#1a1a1a] p-1 shadow-xl">
                        <Select.Viewport>
                          {(["none", "sector", "confidence"] as GroupKey[]).map((k) => (
                            <Select.Item
                              key={k}
                              value={k}
                              className="cursor-pointer rounded px-3 py-1.5 text-xs text-[#a0a0a0] outline-none hover:bg-[#262626] hover:text-white data-[highlighted]:bg-[#262626] data-[highlighted]:text-white"
                            >
                              <Select.ItemText>Group: {k}</Select.ItemText>
                            </Select.Item>
                          ))}
                        </Select.Viewport>
                      </Select.Content>
                    </Select.Portal>
                  </Select.Root>
                </div>

                <div className="ml-auto flex items-center gap-1">
                  <button
                    onClick={() => setViewMode("detailed")}
                    className={`rounded-md p-1.5 transition-colors ${
                      viewMode === "detailed"
                        ? "bg-[#185FA5]/30 text-[#5ba3e6]"
                        : "text-[#666] hover:text-white"
                    }`}
                    title="Detailed cards"
                  >
                    <LayoutGrid className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => setViewMode("compact")}
                    className={`rounded-md p-1.5 transition-colors ${
                      viewMode === "compact"
                        ? "bg-[#185FA5]/30 text-[#5ba3e6]"
                        : "text-[#666] hover:text-white"
                    }`}
                    title="Compact table"
                  >
                    <List className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Summary stats */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <StatCard
                  icon={<BarChart3 className="h-4 w-4 text-[#5ba3e6]" />}
                  label="Scanned"
                  value={String(results.length)}
                />
                <StatCard
                  icon={<TrendingDown className="h-4 w-4 text-red-400" />}
                  label="Avg Decline"
                  value={`${summaryStats.avgDecline}%`}
                />
                <StatCard
                  icon={<Clock className="h-4 w-4 text-yellow-400" />}
                  label="Avg Duration"
                  value={`${summaryStats.avgDuration}mo`}
                />
                <StatCard
                  icon={<TrendingUp className="h-4 w-4 text-green-400" />}
                  label="Avg Recovery"
                  value={`${summaryStats.avgRecovery}%`}
                />
              </div>

              {/* Sector heatmap when grouping by sector */}
              {groupBy === "sector" && (
                <EWSectorHeatmap candidates={modeFiltered} />
              )}
            </>
          )}

          {/* Empty state */}
          {results.length === 0 && !scanning && (
            <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] p-12 text-center">
              <Activity className="mx-auto h-12 w-12 text-[#333]" />
              <h2 className="mt-4 text-lg font-semibold text-white">
                Ready to Scan
              </h2>
              <p className="mx-auto mt-2 max-w-md text-sm text-[#a0a0a0]">
                Choose a scanner mode, pick a universe, adjust your filters, then hit Scan. Results will show
                scored candidates with Fibonacci analysis, wave counts, and AI labels.
              </p>
              <div className="mx-auto mt-6 grid max-w-lg grid-cols-4 gap-3">
                <div className="rounded-lg border border-[#2a2a2a] bg-[#262626] p-3">
                  <p className="text-2xl font-bold text-[#5ba3e6]">4</p>
                  <p className="text-[10px] text-[#666]">Scanner Modes</p>
                </div>
                <div className="rounded-lg border border-[#2a2a2a] bg-[#262626] p-3">
                  <p className="text-2xl font-bold text-[#5ba3e6]">180+</p>
                  <p className="text-[10px] text-[#666]">Stocks</p>
                </div>
                <div className="rounded-lg border border-[#2a2a2a] bg-[#262626] p-3">
                  <p className="text-2xl font-bold text-[#5ba3e6]">20pt</p>
                  <p className="text-[10px] text-[#666]">Scoring</p>
                </div>
                <div className="rounded-lg border border-[#2a2a2a] bg-[#262626] p-3">
                  <p className="text-2xl font-bold text-[#5ba3e6]">AI</p>
                  <p className="text-[10px] text-[#666]">Wave Labels</p>
                </div>
              </div>
            </div>
          )}

          {/* Scanning skeleton */}
          {scanning && results.length === 0 && (
            viewMode === "compact" ? (
              <div className="space-y-2">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div
                    key={i}
                    className="animate-pulse flex items-center gap-4 rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] px-4 py-3"
                  >
                    <div className="h-4 w-14 rounded bg-[#262626]" />
                    <div className="h-4 w-10 rounded bg-[#262626]" />
                    <div className="h-4 w-16 rounded bg-[#262626]" />
                    <div className="h-4 flex-1 rounded bg-[#262626]" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div
                    key={i}
                    className="animate-pulse rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] p-4"
                  >
                    <div className="mb-3 h-5 w-20 rounded bg-[#262626]" />
                    <div className="mb-2 h-3 w-full rounded bg-[#262626]" />
                    <div className="h-3 w-3/4 rounded bg-[#262626]" />
                  </div>
                ))}
              </div>
            )
          )}

          {/* Result cards (grouped or flat) */}
          {viewMode === "compact" ? (
            grouped.map(({ groupLabel, items }) => (
              <div key={groupLabel}>
                {groupLabel !== "__all__" && (
                  <h3 className="mb-2 mt-4 text-sm font-semibold text-[#a0a0a0]">
                    {groupLabel}
                    <span className="ml-2 text-xs text-[#666]">({items.length})</span>
                  </h3>
                )}
                <CompactTable
                  items={items}
                  labels={labels}
                  labeling={labeling}
                  scoreTextColor={scoreTextColor}
                  scoreBgColor={scoreBgColor}
                  confidenceBadge={confidenceBadge}
                  fmtYear={fmtYear}
                  runDeep={runDeep}
                  mode={mode}
                />
              </div>
            ))
          ) : (
            grouped.map(({ groupLabel, items }) => (
              <div key={groupLabel}>
                {groupLabel !== "__all__" && (
                  <h3 className="mb-2 mt-4 text-sm font-semibold text-[#a0a0a0]">
                    {groupLabel}
                    <span className="ml-2 text-xs text-[#666]">({items.length})</span>
                  </h3>
                )}
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {(() => {
                    const itemMatchCount = items.filter((i) => i.wavePositionMatch).length;
                    return items.map((c, idx) => (
                      <Fragment key={c.ticker}>
                        {idx === itemMatchCount && itemMatchCount > 0 && itemMatchCount < items.length && (
                          <div className="col-span-full flex items-center gap-3 py-2">
                            <div className="h-px flex-1 bg-purple-500/30" />
                            <span className="text-xs text-purple-400/70">Other results</span>
                            <div className="h-px flex-1 bg-purple-500/30" />
                          </div>
                        )}
                        <CandidateCard
                          c={c}
                          idx={idx}
                          labels={labels}
                          labeling={labeling}
                          minDecline={minDecline}
                          minMonths={minMonths}
                          minRecovery={minRecovery}
                          getDot={getDot}
                          dotCss={dotCss}
                          scoreTextColor={scoreTextColor}
                          scoreBgColor={scoreBgColor}
                          confidenceBadge={confidenceBadge}
                          fmtYear={fmtYear}
                          runDeep={runDeep}
                          mode={mode}
                        />
                      </Fragment>
                    ));
                  })()}
                </div>
              </div>
            ))
          )}

          {/* Filtered out (collapsed) */}
          {results.length > modeFiltered.length && (
            <details className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a]">
              <summary className="cursor-pointer px-4 py-3 text-sm text-[#a0a0a0] hover:text-white">
                {results.length - modeFiltered.length} tickers filtered out
              </summary>
              <div className="border-t border-[#2a2a2a] px-4 py-3">
                <div className="flex flex-wrap gap-2">
                  {(() => {
                    const passedSet = new Set(modeFiltered.map((c) => c.ticker));
                    return results
                      .filter((c) => !passedSet.has(c.ticker))
                      .map((c) => (
                        <span
                          key={c.ticker}
                          className="rounded bg-[#262626] px-2 py-0.5 text-xs text-[#666]"
                          title={`Score: ${c.enhancedScore.toFixed(1)}/${c.enhancedMax} | Decline: ${c.declinePct.toFixed(1)}% | Recovery: ${c.recoveryPct.toFixed(1)}%`}
                        >
                          {c.ticker}
                        </span>
                      ));
                  })()}
                </div>
              </div>
            </details>
          )}
        </div>
      </div>

      {/* ── Deep Analysis Modal ── */}
      {deepTicker && (
        <Dialog.Root open onOpenChange={() => setDeepTicker(null)}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
            <Dialog.Content className="fixed inset-0 z-50 overflow-y-auto border border-[#2a2a2a] bg-[#1a1a1a] p-4 shadow-xl sm:inset-auto sm:left-1/2 sm:top-1/2 sm:max-w-2xl sm:w-full sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:p-6 sm:overflow-y-visible">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Dialog.Title className="text-lg font-bold text-white">
                    {deepTicker}
                  </Dialog.Title>
                  {deepStructured?.wavePosition && (
                    <span className="rounded-full bg-[#185FA5]/30 px-2.5 py-0.5 text-xs font-medium text-[#5ba3e6]">
                      {deepStructured.wavePosition}
                    </span>
                  )}
                  {deepStructured?.confidence && (
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${confidenceBadge(deepStructured.confidence)}`}
                    >
                      {deepStructured.confidence}
                    </span>
                  )}
                  {deepStructured?.riskLevel && (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        deepStructured.riskLevel === "Low"
                          ? "bg-green-500/20 text-green-400"
                          : deepStructured.riskLevel === "High"
                            ? "bg-red-500/20 text-red-400"
                            : "bg-yellow-500/20 text-yellow-400"
                      }`}
                    >
                      Risk: {deepStructured.riskLevel}
                    </span>
                  )}
                  {deepCandidate?.trueAth != null && (
                    <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-medium text-amber-400 border border-amber-500/30">
                      New ATH: ${deepCandidate.trueAth.toFixed(2)}
                    </span>
                  )}
                  {reliabilityScore != null && (
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                        reliabilityScore.score >= 70
                          ? "bg-green-500/20 text-green-400 border-green-500/30"
                          : reliabilityScore.score >= 40
                            ? "bg-yellow-500/20 text-yellow-400 border-yellow-500/30"
                            : "bg-red-500/20 text-red-400 border-red-500/30"
                      }`}
                      title={`Reliability: ${reliabilityScore.score}% (${reliabilityScore.label})\n\nMacro quality: ${reliabilityScore.breakdown.macroQuality}/25\nMicro quality: ${reliabilityScore.breakdown.microQuality}/15\nWave validity: ${reliabilityScore.breakdown.waveValidity}/15\nCross-framework: ${reliabilityScore.breakdown.crossFramework}/20\nTarget availability: ${reliabilityScore.breakdown.targetAvailability}/15\nStructural penalty: ${reliabilityScore.breakdown.structuralPenalty}`}
                    >
                      Reliability: {reliabilityScore.score}%
                    </span>
                  )}
                </div>
                <Dialog.Close className="rounded-md p-1 text-[#a0a0a0] hover:text-white">
                  <X className="h-5 w-5" />
                </Dialog.Close>
              </div>
              <p className="mb-3 text-[11px] text-[#666]">Timeframes: {htf} / {ltf}</p>

              {/* Tab switcher */}
              <div className="mb-4 flex gap-2 border-b border-[#2a2a2a] pb-2">
                <button
                  onClick={() => setDeepTab("analysis")}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                    deepTab === "analysis"
                      ? "bg-[#185FA5]/30 text-[#5ba3e6] ring-1 ring-[#185FA5]"
                      : "bg-[#262626] text-[#a0a0a0] hover:text-white"
                  }`}
                >
                  Analysis
                </button>
                {deepCandidate?.series && (
                  <button
                    onClick={() => setDeepTab("chart")}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      deepTab === "chart"
                        ? "bg-[#185FA5]/30 text-[#5ba3e6] ring-1 ring-[#185FA5]"
                        : "bg-[#262626] text-[#a0a0a0] hover:text-white"
                    }`}
                  >
                    Chart
                  </button>
                )}
              </div>

              {deepTab === "chart" && deepCandidate?.series ? (
                <div className="flex justify-center">
                  <EWDeepChart
                    series={deepCandidate.series}
                    waveLabels={deepCandidate.waveCount?.waves}
                    fibLevels={deepCandidate.fibAnalysis?.levels}
                    fibExtensions={deepCandidate.fibAnalysis?.extensions}
                    keyLevels={deepStructured?.keyLevels}
                    nextTarget={deepStructured?.nextTarget}
                    invalidation={deepStructured?.invalidation}
                    width={600}
                    height={360}
                  />
                </div>
              ) : deepLoading ? (
                <div className="flex flex-col items-center justify-center gap-3 py-12">
                  <div className="flex items-center">
                    <Loader2 className="h-6 w-6 animate-spin text-[#5ba3e6]" />
                    <span className="ml-2 text-sm text-[#a0a0a0]">{deepPhase}</span>
                  </div>
                  <button
                    onClick={() => { deepAbort.current?.abort(); setDeepLoading(false); setDeepAnalysis(""); }}
                    className="rounded-md border border-[#2a2a2a] px-3 py-1.5 text-xs text-[#a0a0a0] hover:text-white hover:border-[#444] transition-colors"
                  >
                    Cancel
                  </button>
                </div>
              ) : deepStructured?.primaryCount ? (
                <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-2">
                  {/* Primary & Alternate counts */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="rounded-lg border border-[#2a2a2a] bg-[#262626] p-3">
                      <p className="text-[10px] uppercase tracking-wider text-[#666]">Primary Count</p>
                      <p className="mt-1 text-sm text-[#e6e6e6]">{deepStructured.primaryCount}</p>
                    </div>
                    <div className="rounded-lg border border-[#2a2a2a] bg-[#262626] p-3">
                      <p className="text-[10px] uppercase tracking-wider text-[#666]">Alternate Count</p>
                      <p className="mt-1 text-sm text-[#e6e6e6]">{deepStructured.alternateCount || "N/A"}</p>
                    </div>
                  </div>

                  {/* Wave Counts: Macro (Weekly) & Micro (Daily) side-by-side */}
                  {deepCandidate?.waveCount && (() => {
                    const macroWc = deepCandidate.waveCount;
                    const macroStatus = getWaveStatusInfo(macroWc, deepCandidate.current);
                    const microWc = deepCandidate.dailyWaveCount;
                    const microStatus = microWc ? getWaveStatusInfo(microWc, deepCandidate.current) : null;
                    const altWc = macroWc.alternateCount;
                    const altStatus = altWc ? getWaveStatusInfo(altWc, deepCandidate.current) : null;
                    const wavesCollapsed = collapsed.has("deep-waves");

                    const renderWaveColumn = (
                      wc: typeof macroWc,
                      status: typeof macroStatus,
                      label: string,
                      color: "purple" | "cyan",
                      series?: typeof deepCandidate.series,
                    ) => {
                      const c1 = color === "purple" ? "text-purple-300" : "text-cyan-300";
                      const c2 = color === "purple" ? "text-purple-200" : "text-cyan-200";
                      const borderC = color === "purple" ? "border-purple-500/10" : "border-cyan-500/10";
                      const tgtC = color === "purple" ? "text-purple-200/70" : "text-cyan-200/50";
                      return (
                        <div className="min-w-0">
                          <p className="text-[10px] uppercase tracking-wider text-[#666] mb-1.5">{label}</p>
                          <div className="flex flex-wrap items-center gap-1.5 mb-1">
                            <span className={`text-sm font-bold ${c1}`}>
                              {wc.waves.map((w) => w.label).join("-")}
                            </span>
                            <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-medium ${
                              wc.isValid ? "bg-green-500/15 text-green-400/80" : "bg-yellow-500/15 text-yellow-400/80"
                            }`}>
                              {wc.isValid ? "Valid" : "Partial"} ({wc.score})
                            </span>
                            <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-medium ${
                              status.status === "completed" ? "bg-green-500/15 text-green-400/80"
                              : status.status === "in_progress" ? "bg-yellow-500/15 text-yellow-400/80"
                              : "bg-blue-500/15 text-blue-400/80"
                            }`}>
                              {status.statusLabel}
                            </span>
                          </div>
                          <p className={`text-xs font-medium ${c2} mb-1.5`}>{status.currentWave}</p>
                          {wc.violations.length > 0 && (
                            <p className="text-[9px] text-red-400/70 mb-1.5">
                              {wc.violations.join(", ")}
                            </p>
                          )}
                          {/* Wave table */}
                          <table className="w-full text-[11px]">
                            <thead>
                              <tr className="text-[9px] uppercase text-[#555]">
                                <th className="text-left font-medium pb-0.5 w-8">Wave</th>
                                <th className="text-right font-medium pb-0.5">Price</th>
                                <th className="text-left font-medium pb-0.5 pl-2">Date</th>
                                <th className="text-left font-medium pb-0.5 pl-1">Type</th>
                              </tr>
                            </thead>
                            <tbody>
                              {wc.waves.map((w) => {
                                const ts = w.timestamp ?? series?.timestamps[w.index];
                                const dateStr = ts
                                  ? new Date(ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" })
                                  : "—";
                                return (
                                  <tr key={w.label}>
                                    <td className={`font-mono font-bold ${c1} py-px`}>W{w.label}</td>
                                    <td className="text-right font-mono text-[#e6e6e6]/80 py-px">${w.price.toFixed(2)}</td>
                                    <td className="font-mono text-[#888] pl-2 py-px">{dateStr}</td>
                                    <td className={`pl-1 py-px ${w.type === "high" ? "text-green-400/70" : "text-red-400/70"}`}>{w.type}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                          {/* Targets */}
                          {status.targets.length > 0 && (() => {
                            const aboveCount = status.targets.filter(t => t.price > deepCandidate.current).length;
                            const targetArrow = aboveCount > status.targets.length / 2 ? "↑" : "↓";
                            return (
                              <div className={`mt-2 border-t ${borderC} pt-1.5`}>
                                <p className="text-[9px] uppercase tracking-wider text-[#555] mb-0.5">
                                  Targets{" "}
                                  <span className={targetArrow === "↑" ? "text-green-400" : "text-red-400"}>{targetArrow}</span>
                                </p>
                                {status.targets.map((t, i) => {
                                  const pctAway = Math.abs(t.price - deepCandidate.current) / deepCandidate.current;
                                  const isHit = targetArrow === "↑" ? deepCandidate.current >= t.price : deepCandidate.current <= t.price;
                                  const isApproaching = !isHit && pctAway <= 0.02;
                                  return (
                                    <div key={`${t.label}-${t.price}`} className="flex justify-between text-[11px]">
                                      <span className={tgtC}>{t.label}</span>
                                      <span className={`font-mono ${isHit ? "text-green-400" : isApproaching ? "text-yellow-400" : "text-[#e6e6e6]"}`}>
                                        ${t.price.toFixed(2)}{isHit ? " ✓" : ""}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          })()}
                        </div>
                      );
                    };

                    return (
                    <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a]">
                      <button
                        onClick={() => toggleSection("deep-waves")}
                        className="flex w-full items-center justify-between px-3 py-2 text-[10px] font-medium uppercase tracking-wider text-[#a0a0a0]"
                      >
                        <span>Wave Counts <span className="normal-case text-[#666]">({macroWc.waves.map((w) => w.label).join("-")})</span></span>
                        <ChevronRight className={`h-3 w-3 transition-transform ${wavesCollapsed ? "" : "rotate-90"}`} />
                      </button>
                      {!wavesCollapsed && (
                        <div className="border-t border-[#2a2a2a] p-3">
                          <div className={`grid gap-4 ${microWc ? "grid-cols-2" : "grid-cols-1"}`}>
                            {/* Macro (Weekly) column */}
                            <div className="rounded-lg border border-purple-500/20 bg-purple-500/5 p-2.5">
                              {renderWaveColumn(macroWc, macroStatus, "Macro (Weekly)", "purple", deepCandidate.series)}
                            </div>
                            {/* Micro (Daily) column */}
                            {microWc && microStatus && (
                              <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-2.5">
                                {renderWaveColumn(microWc, microStatus, "Micro (Daily)", "cyan", deepCandidate.dailySeries)}
                              </div>
                            )}
                          </div>
                          {/* Alternate count row below */}
                          {altWc && altStatus && (
                            <div className="mt-3 rounded-lg border border-purple-500/10 bg-purple-500/[0.02] p-2.5">
                              {renderWaveColumn(altWc, altStatus, "Alternate Count", "purple", deepCandidate.series)}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    );
                  })()}

                  {/* Targets & Invalidation */}
                  <div className="grid grid-cols-3 gap-3">
                    {(deepStructured.nextTargets?.length ? deepStructured.nextTargets : deepStructured.nextTarget ? [{ label: "Target", price: deepStructured.nextTarget }] : []).map((t, i) => {
                      const resistance = deepCandidate?.series?.close
                        ? checkTargetResistance(t.price, deepCandidate.series.close, deepCandidate.series.volume)
                        : null;
                      return (
                      <div key={`target-${t.label}-${t.price}`} className={`rounded-lg border p-3 ${i === 0 ? "border-green-500/20 bg-green-500/5" : "border-emerald-500/15 bg-emerald-500/[0.03]"}`}>
                        <p className="text-[10px] uppercase tracking-wider text-[#666]">{t.label}</p>
                        <p className={`mt-1 text-lg font-bold ${resistance?.isNearResistance ? "text-amber-400" : i === 0 ? "text-green-400" : "text-emerald-400/80"}`}>
                          ${t.price.toFixed(2)}
                          {resistance?.isNearResistance && (
                            <span className="ml-1 text-xs font-normal text-amber-400/70">(resistance)</span>
                          )}
                        </p>
                      </div>
                      );
                    })}
                    {deepStructured.invalidation && (
                      <div className="rounded-lg border border-red-500/20 bg-red-500/5 p-3">
                        <p className="text-[10px] uppercase tracking-wider text-[#666]">Invalidation</p>
                        <p className="mt-1 text-lg font-bold text-red-400">
                          ${deepStructured.invalidation.toFixed(2)}
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Confluence Zones (V3) */}
                  {deepCandidate?.fibAnalysis?.confluenceZones && deepCandidate.fibAnalysis.confluenceZones.length > 0 && (
                    <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 p-3">
                      <p className="mb-2 text-[10px] uppercase tracking-wider text-[#666]">Confluence Zones</p>
                      <div className="space-y-1">
                        {deepCandidate.fibAnalysis.confluenceZones.map((z) => (
                          <div key={`zone-${z.price}`} className="flex justify-between text-xs">
                            <span className="text-[#5ba3e6]">{z.levels.join(" + ")}</span>
                            <span className="font-mono text-[#e6e6e6]">${z.price.toFixed(2)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Key Levels */}
                  {deepStructured.keyLevels?.length > 0 && (
                    <div className="rounded-lg border border-[#2a2a2a] bg-[#262626] p-3">
                      <p className="mb-2 text-[10px] uppercase tracking-wider text-[#666]">Key Levels</p>
                      <div className="grid grid-cols-2 gap-2">
                        {deepStructured.keyLevels.map((kl) => (
                          <div key={`kl-${kl.label}-${kl.price}`} className="flex justify-between text-xs">
                            <span className="text-[#a0a0a0]">{kl.label}</span>
                            <span className="font-mono text-[#e6e6e6]">${kl.price.toFixed(2)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Summary */}
                  <div className="whitespace-pre-wrap text-sm leading-relaxed text-[#c0c0c0]">
                    {deepStructured.summary}
                  </div>
                </div>
              ) : (
                <div className="max-h-[60vh] overflow-y-auto pr-2">
                  <div className="whitespace-pre-wrap text-sm leading-relaxed text-[#c0c0c0]">
                    {deepAnalysis}
                  </div>
                  {deepAnalysis.startsWith("Error:") && deepCandidate && (
                    <button
                      onClick={() => runDeep(deepCandidate)}
                      className="mt-3 rounded-md border border-[#2a2a2a] bg-[#262626] px-3 py-1.5 text-xs text-[#a0a0a0] hover:text-white hover:border-[#444] transition-colors"
                    >
                      Retry Analysis
                    </button>
                  )}
                </div>
              )}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}

      {/* ── Universe Builder Modal ── */}
      <EWUniverseBuilder
        open={showUniverseBuilder}
        onOpenChange={setShowUniverseBuilder}
        onUniverseCreated={() => {
          setCustomUniverses(loadCustomUniverses());
        }}
      />

      {/* ── Alert Config Modal ── */}
      <EWAlertConfig
        open={showAlertConfig}
        onOpenChange={setShowAlertConfig}
        defaultMode={mode}
        defaultUniverse={universe}
        defaultFilters={{ minDecline, minMonths, minRecovery }}
      />
    </div>
  );
}

// ── Helpers (stable refs, outside component) ──

function scoreTextColor(n: number): string {
  if (n >= 0.7) return "text-green-400";
  if (n >= 0.4) return "text-yellow-400";
  return "text-red-400";
}

function scoreBgColor(n: number): string {
  if (n >= 0.7) return "bg-green-500";
  if (n >= 0.4) return "bg-yellow-500";
  return "bg-red-500";
}

function confidenceBadge(tier: string): string {
  switch (tier) {
    case "high":
      return "bg-green-500/20 text-green-400 border-green-500/30";
    case "probable":
      return "bg-yellow-500/20 text-yellow-400 border-yellow-500/30";
    default:
      return "bg-gray-500/20 text-gray-400 border-gray-500/30";
  }
}

function fmtYear(y: number): string {
  return String(y);
}

type DotStatus = "pass" | "warn" | "fail";
function getDot(value: number, threshold: number): DotStatus {
  if (value >= threshold) return "pass";
  if (value >= threshold * 0.5) return "warn";
  return "fail";
}
const dotCss: Record<DotStatus, string> = {
  pass: "bg-green-400",
  warn: "bg-yellow-400",
  fail: "bg-red-400",
};

// ── Sub-components ──

const CandidateCard = memo(function CandidateCard({
  c,
  idx,
  labels,
  labeling,
  minDecline,
  minMonths,
  minRecovery,
  getDot,
  dotCss,
  scoreTextColor,
  scoreBgColor,
  confidenceBadge,
  fmtYear,
  runDeep,
  mode,
}: {
  c: EnhancedScoredCandidate;
  idx: number;
  labels: Record<string, string>;
  labeling: boolean;
  minDecline: number;
  minMonths: number;
  minRecovery: number;
  getDot: (value: number, threshold: number) => "pass" | "warn" | "fail";
  dotCss: Record<string, string>;
  scoreTextColor: (n: number) => string;
  scoreBgColor: (n: number) => string;
  confidenceBadge: (tier: string) => string;
  fmtYear: (y: number) => string;
  runDeep: (c: EnhancedScoredCandidate) => void;
  mode: ScannerMode;
}) {
  const [wlOpen, setWlOpen] = useState(false);
  const [wlAdded, setWlAdded] = useState<string | null>(null);
  const watchlists = wlOpen ? loadWatchlists() : [];
  const pct = Math.round(c.enhancedNormalized * 100);
  const isHigh = c.enhancedNormalized >= 0.7;
  const declineDot = getDot(c.declinePct, minDecline);
  const directionDot: "pass" | "warn" | "fail" = c.athYear <= c.lowYear ? "pass" : "fail";
  const durationDot = getDot(c.monthsDecline, minMonths);
  const recoveryDot = getDot(c.recoveryPct, minRecovery);

  return (
    <div
      className={`ew-card-in group rounded-lg border bg-[#1a1a1a] transition-colors hover:border-[#3a3a3a] ${
        isHigh ? "border-green-500/40" : "border-[#2a2a2a]"
      }`}
      style={{ animationDelay: `${idx * 50}ms` }}
    >
      {/* Top: Ticker + Score + Confidence */}
      <div className="flex items-center justify-between border-b border-[#2a2a2a] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-base font-bold text-white">{c.ticker}</span>
          <span className="truncate text-xs text-[#a0a0a0]">{c.name}</span>
          <span
            className={`rounded-full border px-1.5 py-0.5 text-[9px] font-medium ${confidenceBadge(c.confidenceTier)}`}
          >
            {c.confidenceTier}
          </span>
          {c.wavePositionMatch && (
            <span className="rounded-full bg-purple-500/20 px-1.5 py-0.5 text-[9px] font-medium text-purple-400">
              EW Match
            </span>
          )}
          {c.mtfConfirmation && (
            <span
              className={`rounded-full px-1.5 py-0.5 text-[9px] font-medium ${
                c.mtfConfirmation.alignment === "confirmed"
                  ? "bg-green-500/20 text-green-400"
                  : c.mtfConfirmation.alignment === "conflicting"
                    ? "bg-red-500/20 text-red-400"
                    : "bg-yellow-500/20 text-yellow-400"
              }`}
              title={c.mtfConfirmation.details}
            >
              MTF {c.mtfConfirmation.alignment === "confirmed" ? "\u2713" : c.mtfConfirmation.alignment === "conflicting" ? "\u2717" : "?"}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <div className="h-1.5 w-10 overflow-hidden rounded-full bg-[#262626]">
            <div
              className={`h-full rounded-full ${scoreBgColor(c.enhancedNormalized)}`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className={`text-sm font-bold ${scoreTextColor(c.enhancedNormalized)}`}>
            {pct}%
          </span>
        </div>
      </div>

      {/* Body: Finding rows */}
      <div className="space-y-1.5 px-4 pt-3 pb-1">
        <FindingRow dot={declineDot} dotCss={dotCss} label="Decline" value={`${c.declinePct.toFixed(1)}% (\u2265${minDecline}%)`} />
        <FindingRow dot={directionDot} dotCss={dotCss} label="Direction" value={directionDot === "pass" ? "ATH \u2192 Low correct" : "ATH after Low"} />
        <FindingRow dot={durationDot} dotCss={dotCss} label="Duration" value={`${c.monthsDecline.toFixed(0)}mo (\u2265${minMonths}mo)`} />
        <FindingRow dot={recoveryDot} dotCss={dotCss} label="Recovery" value={`${c.recoveryPct.toFixed(1)}% (\u2265${minRecovery}%)`} />

        {/* New analysis dots */}
        {c.fibAnalysis && (
          <FindingRow
            dot={c.fibAnalysis.withinGoldenZone ? "pass" : c.fibAnalysis.retracementDepth >= 0.236 ? "warn" : "fail"}
            dotCss={dotCss}
            label="Fib Zone"
            value={c.fibAnalysis.depthLabel}
          />
        )}
        {c.volumeAnalysis && (
          <FindingRow
            dot={c.volumeAnalysis.confirmation ? "pass" : c.volumeAnalysis.volumeTrend === "neutral" ? "warn" : "fail"}
            dotCss={dotCss}
            label="Volume"
            value={c.volumeAnalysis.volumeTrend}
          />
        )}
        {c.structureAnalysis && (
          <FindingRow
            dot={c.structureAnalysis.classification === "impulsive" ? "pass" : c.structureAnalysis.classification === "corrective" ? "warn" : "fail"}
            dotCss={dotCss}
            label="Structure"
            value={`${c.structureAnalysis.classification} (${c.structureAnalysis.swingCount} swings)`}
          />
        )}
        {c.waveCount && (
          <FindingRow
            dot={c.waveCount.isValid && c.waveCount.score >= 50 ? "pass" : c.waveCount.score > 30 ? "warn" : "fail"}
            dotCss={dotCss}
            label="Wave Count"
            value={`${c.waveCount.waves.map((w) => w.label).join("-")} (${c.waveCount.score}/100${c.waveCount.isValid ? " valid" : ""})`}
          />
        )}
        {c.waveCount?.position && (
          <div className="flex items-start gap-2 text-xs">
            <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full bg-purple-400" />
            <span className="text-purple-300">{c.waveCount.position}</span>
          </div>
        )}
        {(() => {
          // Collect all upside targets from fib extensions + wave recovery + ATH retracement
          const allTargets: { label: string; price: number }[] = [];
          if (c.fibAnalysis?.extensions) {
            for (const e of c.fibAnalysis.extensions) {
              if (e.price > c.current * 1.005) allTargets.push({ label: e.label, price: e.price });
            }
          }
          // Wave counter recovery/extension targets
          if (c.waveCount) {
            const wInfo = getWaveStatusInfo(c.waveCount, c.current);
            for (const t of wInfo.targets) {
              if (t.price > c.current * 1.005) allTargets.push(t);
            }
          }
          // Fibonacci retracement levels from low toward ATH (recovery targets)
          {
            const ath = c.trueAth ?? c.ath;
            const lo = c.trueLow ?? c.low;
            const rng = ath - lo;
            if (rng > 0) {
              for (const [r, lbl] of [[0.382, "38.2%"], [0.5, "50%"], [0.618, "61.8%"]] as const) {
                const p = lo + rng * r;
                if (p > c.current * 1.005) allTargets.push({ label: `${lbl} retracement`, price: Math.round(p * 100) / 100 });
              }
            }
          }
          // De-duplicate by price (within 0.5%)
          allTargets.sort((a, b) => a.price - b.price);
          const unique = allTargets.filter((t, i) =>
            !allTargets.slice(0, i).some((u) => Math.abs(u.price - t.price) / t.price < 0.005)
          );
          const next3 = unique.slice(0, 3);
          if (next3.length === 0) return null;
          return (
            <div className="flex items-start gap-2 text-xs">
              <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full bg-green-400" />
              <span className="text-[#a0a0a0]">
                {next3.map((t, i) => (
                  <span key={i}>
                    {i > 0 && <span className="text-[#555]"> → </span>}
                    <span className="text-[#c0c0c0]">T{i + 1}:</span>{" "}
                    <span className={`font-mono ${i < 2 ? "text-green-400" : "text-green-400/60"}`}>${t.price.toFixed(2)}</span>
                    <span className="text-[#666] ml-0.5">({t.label})</span>
                  </span>
                ))}
              </span>
            </div>
          );
        })()}

        {/* EW Label */}
        {labels[c.ticker] ? (
          <div className="flex items-start gap-2 text-xs">
            <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full bg-cyan-400" />
            <span className="text-[#5ba3e6]">{labels[c.ticker]}</span>
          </div>
        ) : labeling ? (
          <div className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#333]" />
            <div className="h-3 w-3/4 animate-pulse rounded bg-[#262626]" />
          </div>
        ) : null}
      </div>

      {/* Sparkline */}
      {c.series && (
        <div className="flex justify-center px-4 py-1">
          <EWSparkline
            series={c.series}
            athIdx={c.athIdx}
            lowIdx={c.lowIdx}
            fibLevels={c.fibAnalysis?.levels}
            waveLabels={c.waveCount?.waves}
            width={200}
            height={50}
          />
        </div>
      )}

      {/* Fib Bar */}
      {c.fibAnalysis && (
        <div className="flex justify-center px-4 pb-1">
          <EWFibBar retracementDepth={c.fibAnalysis.retracementDepth} extensions={c.fibAnalysis.extensions} width={200} height={22} />
        </div>
      )}

      {/* Price Grid */}
      <div className="mx-4 grid grid-cols-3 gap-2 border-t border-[#2a2a2a] py-3 text-center text-xs">
        <div>
          <p className="text-[#666]">ATH</p>
          <p className="font-mono font-medium text-[#e6e6e6]">${c.ath.toFixed(2)}</p>
          <p className="text-[#555]">{fmtYear(c.athYear)}</p>
        </div>
        <div>
          <p className="text-[#666]">Low</p>
          <p className="font-mono font-medium text-red-400">${c.low.toFixed(2)}</p>
          <p className="text-[#555]">{fmtYear(c.lowYear)}</p>
        </div>
        <div>
          <p className="text-[#666]">Current</p>
          <p className="font-mono font-medium text-green-400">${c.current.toFixed(2)}</p>
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between border-t border-[#2a2a2a] px-4 py-2.5">
        <div className="flex gap-3 text-xs text-[#a0a0a0]">
          <span>
            <TrendingDown className="mr-0.5 inline h-3 w-3 text-red-400" />
            {c.declinePct.toFixed(1)}%
          </span>
          <span>
            <Clock className="mr-0.5 inline h-3 w-3 text-yellow-400" />
            {c.monthsDecline.toFixed(0)}mo
          </span>
          <span>
            <TrendingUp className="mr-0.5 inline h-3 w-3 text-green-400" />
            {c.recoveryPct.toFixed(1)}%
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="relative">
            <button
              onClick={() => setWlOpen(!wlOpen)}
              className="flex items-center gap-1 rounded-md border border-[#2a2a2a] bg-[#262626] px-2 py-1 text-xs text-[#a0a0a0] transition-colors hover:border-[#3a3a3a] hover:text-white"
              title="Add to watchlist"
            >
              {wlAdded ? <Check className="h-3 w-3 text-green-400" /> : <ListPlus className="h-3 w-3" />}
            </button>
            {wlOpen && (
              <div className="absolute bottom-full right-0 z-50 mb-1 w-44 rounded-md border border-[#2a2a2a] bg-[#1a1a1a] p-1 shadow-xl">
                {watchlists.length === 0 ? (
                  <p className="px-2 py-1.5 text-[10px] text-[#666]">No watchlists. Create one on the Watchlists page.</p>
                ) : (
                  watchlists.map((wl) => (
                    <button
                      key={wl.id}
                      onClick={() => {
                        const ok = addToWatchlist(wl.id, c, mode);
                        setWlOpen(false);
                        if (ok) { setWlAdded(wl.id); setTimeout(() => setWlAdded(null), 1500); }
                      }}
                      className="flex w-full items-center justify-between rounded px-2 py-1.5 text-xs text-[#a0a0a0] hover:bg-[#262626] hover:text-white"
                    >
                      <span className="truncate">{wl.name}</span>
                      <span className="text-[10px] text-[#555]">{wl.items.length}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
          <button
            onClick={() => runDeep(c)}
            className="flex items-center gap-1 rounded-md border border-[#2a2a2a] bg-[#262626] px-2.5 py-1 text-xs text-[#a0a0a0] transition-colors hover:border-[#3a3a3a] hover:text-white"
          >
            Deep Analysis
            <ChevronRight className="h-3 w-3" />
          </button>
        </div>
      </div>
    </div>
  );
});

function CompactTable({
  items,
  labels,
  labeling,
  scoreTextColor,
  scoreBgColor,
  confidenceBadge,
  fmtYear,
  runDeep,
  mode,
}: {
  items: EnhancedScoredCandidate[];
  labels: Record<string, string>;
  labeling: boolean;
  scoreTextColor: (n: number) => string;
  scoreBgColor: (n: number) => string;
  confidenceBadge: (tier: string) => string;
  fmtYear: (y: number) => string;
  runDeep: (c: EnhancedScoredCandidate) => void;
  mode: ScannerMode;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleExpand = (ticker: string) => {
    setExpanded((prev) => {
      const s = new Set(prev);
      if (s.has(ticker)) s.delete(ticker); else s.add(ticker);
      return s;
    });
  };

  const tblMatchCount = useMemo(() => items.filter((i) => i.wavePositionMatch).length, [items]);

  // Build flat row array: items + optional wave-position divider
  const flatRows = useMemo(() => {
    const rows: ({ type: "divider" } | { type: "item"; c: EnhancedScoredCandidate; idx: number })[] = [];
    items.forEach((c, idx) => {
      if (idx === tblMatchCount && tblMatchCount > 0 && tblMatchCount < items.length) {
        rows.push({ type: "divider" });
      }
      rows.push({ type: "item", c, idx });
    });
    return rows;
  }, [items, tblMatchCount]);

  // Virtualize when > 30 items
  const parentRef = useRef<HTMLDivElement>(null);
  const useVirtual = items.length > 30;

  const virtualizer = useVirtualizer({
    count: useVirtual ? flatRows.length : 0,
    getScrollElement: () => parentRef.current,
    estimateSize: (i) => {
      const row = flatRows[i];
      if (row.type === "divider") return 28;
      return expanded.has(row.c.ticker) ? 200 : 44;
    },
    overscan: 10,
  });

  const renderRow = (row: typeof flatRows[number]) => {
    if (row.type === "divider") {
      return (
        <tr>
          <td colSpan={8} className="px-3 py-1.5">
            <div className="flex items-center gap-3">
              <div className="h-px flex-1 bg-purple-500/30" />
              <span className="text-[10px] text-purple-400/70">Other results</span>
              <div className="h-px flex-1 bg-purple-500/30" />
            </div>
          </td>
        </tr>
      );
    }
    const { c, idx } = row;
    const pct = Math.round(c.enhancedNormalized * 100);
    const isExpanded = expanded.has(c.ticker);
    return (
      <Fragment key={c.ticker}>
        <tr
          onClick={() => toggleExpand(c.ticker)}
          className="cursor-pointer border-b border-[#2a2a2a] bg-[#1a1a1a] transition-colors hover:bg-[#222]"
        >
          <td className="px-3 py-2.5">
            <div className="flex items-center gap-2">
              <ChevronRight className={`h-3 w-3 shrink-0 text-[#555] transition-transform ${isExpanded ? "rotate-90" : ""}`} />
              {c.wavePositionMatch && (
                <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-purple-500" title="EW wave position match" />
              )}
              <span className="font-bold text-white">{c.ticker}</span>
              <span className="hidden truncate text-[#666] sm:inline">{c.name}</span>
            </div>
          </td>
          <td className="px-2 py-2.5 text-right">
            <div className="flex items-center justify-end gap-1.5">
              <div className="h-1.5 w-8 overflow-hidden rounded-full bg-[#262626]">
                <div
                  className={`h-full rounded-full ${scoreBgColor(c.enhancedNormalized)}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className={`font-bold ${scoreTextColor(c.enhancedNormalized)}`}>{pct}%</span>
            </div>
          </td>
          <td className="px-2 py-2.5">
            <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-medium ${confidenceBadge(c.confidenceTier)}`}>
              {c.confidenceTier}
            </span>
          </td>
          <td className="px-2 py-2.5 text-right font-mono text-red-400">{c.declinePct.toFixed(1)}%</td>
          <td className="hidden px-2 py-2.5 text-right font-mono text-yellow-400 sm:table-cell">{c.monthsDecline.toFixed(0)}mo</td>
          <td className="hidden px-2 py-2.5 text-right font-mono text-green-400 sm:table-cell">{c.recoveryPct.toFixed(1)}%</td>
          <td className="max-w-[180px] truncate px-2 py-2.5 text-[#5ba3e6]">
            {labels[c.ticker] ?? (labeling ? "..." : "")}
          </td>
          <td className="px-2 py-2.5 text-right">
            <button
              onClick={(e) => { e.stopPropagation(); runDeep(c); }}
              className="rounded-md border border-[#2a2a2a] bg-[#262626] px-3 py-2 text-xs text-[#a0a0a0] transition-colors hover:border-[#3a3a3a] hover:text-white min-h-[44px] min-w-[44px]"
            >
              Deep
            </button>
          </td>
        </tr>
        {isExpanded && (
          <tr className="border-b border-[#2a2a2a]">
            <td colSpan={8} className="bg-[#161616] px-4 py-3">
              <CompactExpandedRow c={c} />
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  return (
    <div ref={parentRef} className="overflow-x-auto rounded-lg border border-[#2a2a2a]" style={useVirtual ? { maxHeight: "70vh", overflowY: "auto" } : undefined}>
      <table className="w-full text-xs">
        <thead className={useVirtual ? "sticky top-0 z-10" : undefined}>
          <tr className="border-b border-[#2a2a2a] bg-[#1a1a1a] text-[9px] uppercase tracking-wider text-[#666]">
            <th className="px-3 py-2 text-left font-medium">Ticker</th>
            <th className="px-2 py-2 text-right font-medium">Score</th>
            <th className="px-2 py-2 text-left font-medium">Confidence</th>
            <th className="px-2 py-2 text-right font-medium">Decline</th>
            <th className="hidden px-2 py-2 text-right font-medium sm:table-cell">Duration</th>
            <th className="hidden px-2 py-2 text-right font-medium sm:table-cell">Recovery</th>
            <th className="px-2 py-2 text-left font-medium">AI Label</th>
            <th className="px-2 py-2 text-right font-medium"></th>
          </tr>
        </thead>
        <tbody>
          {useVirtual ? (
            <>
              {virtualizer.getVirtualItems().length > 0 && (
                <tr style={{ height: virtualizer.getVirtualItems()[0].start }}>
                  <td colSpan={8} />
                </tr>
              )}
              {virtualizer.getVirtualItems().map((virtualRow) => {
                const row = flatRows[virtualRow.index];
                return (
                  <Fragment key={virtualRow.key}>
                    {renderRow(row)}
                  </Fragment>
                );
              })}
              {virtualizer.getVirtualItems().length > 0 && (
                <tr style={{ height: virtualizer.getTotalSize() - (virtualizer.getVirtualItems().at(-1)?.end ?? 0) }}>
                  <td colSpan={8} />
                </tr>
              )}
            </>
          ) : (
            flatRows.map((row, i) => (
              <Fragment key={row.type === "divider" ? `div-${i}` : row.c.ticker}>
                {renderRow(row)}
              </Fragment>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Expanded row details for CompactTable — separated for clarity. */
function CompactExpandedRow({ c }: { c: EnhancedScoredCandidate }) {
  return (
    <div className="flex flex-wrap gap-4">
      {/* Left: analysis details */}
      <div className="min-w-[200px] flex-1 space-y-1.5 text-xs">
        {c.fibAnalysis && (
          <div className="flex items-center gap-2">
            <span className={`inline-block h-2 w-2 rounded-full ${c.fibAnalysis.withinGoldenZone ? "bg-green-400" : "bg-yellow-400"}`} />
            <span className="text-[#c0c0c0]">Fib:</span>
            <span className="text-[#a0a0a0]">{c.fibAnalysis.depthLabel}</span>
          </div>
        )}
        {c.volumeAnalysis && (
          <div className="flex items-center gap-2">
            <span className={`inline-block h-2 w-2 rounded-full ${c.volumeAnalysis.confirmation ? "bg-green-400" : "bg-yellow-400"}`} />
            <span className="text-[#c0c0c0]">Volume:</span>
            <span className="text-[#a0a0a0]">{c.volumeAnalysis.volumeTrend}</span>
          </div>
        )}
        {c.structureAnalysis && (
          <div className="flex items-center gap-2">
            <span className={`inline-block h-2 w-2 rounded-full ${c.structureAnalysis.classification === "impulsive" ? "bg-green-400" : "bg-yellow-400"}`} />
            <span className="text-[#c0c0c0]">Structure:</span>
            <span className="text-[#a0a0a0]">{c.structureAnalysis.classification} ({c.structureAnalysis.swingCount} swings)</span>
          </div>
        )}
        {c.waveCount && (
          <div className="flex items-center gap-2">
            <span className={`inline-block h-2 w-2 rounded-full ${c.waveCount.isValid && c.waveCount.score >= 50 ? "bg-green-400" : "bg-yellow-400"}`} />
            <span className="text-[#c0c0c0]">Waves:</span>
            <span className="text-[#a0a0a0]">{c.waveCount.waves.map((w) => w.label).join("-")} ({c.waveCount.score}/100)</span>
          </div>
        )}
        {/* Duration & Recovery (visible here on mobile since columns are hidden) */}
        <div className="flex items-center gap-2 sm:hidden">
          <span className="inline-block h-2 w-2 rounded-full bg-yellow-400" />
          <span className="text-[#c0c0c0]">Duration:</span>
          <span className="text-[#a0a0a0]">{c.monthsDecline.toFixed(0)}mo</span>
        </div>
        <div className="flex items-center gap-2 sm:hidden">
          <span className="inline-block h-2 w-2 rounded-full bg-green-400" />
          <span className="text-[#c0c0c0]">Recovery:</span>
          <span className="text-[#a0a0a0]">{c.recoveryPct.toFixed(1)}%</span>
        </div>
        {(() => {
          const tgts: { label: string; price: number }[] = [];
          if (c.fibAnalysis?.extensions) {
            for (const e of c.fibAnalysis.extensions) {
              if (e.price > c.current * 1.005) tgts.push({ label: e.label, price: e.price });
            }
          }
          if (c.waveCount) {
            const wInfo = getWaveStatusInfo(c.waveCount, c.current);
            for (const t of wInfo.targets) {
              if (t.price > c.current * 1.005) tgts.push(t);
            }
          }
          {
            const ath = c.trueAth ?? c.ath;
            const lo = c.trueLow ?? c.low;
            const rng = ath - lo;
            if (rng > 0) {
              for (const [r, lbl] of [[0.382, "38.2%"], [0.5, "50%"], [0.618, "61.8%"]] as const) {
                const p = lo + rng * r;
                if (p > c.current * 1.005) tgts.push({ label: `${lbl} retracement`, price: Math.round(p * 100) / 100 });
              }
            }
          }
          tgts.sort((a, b) => a.price - b.price);
          const uq = tgts.filter((t, i) =>
            !tgts.slice(0, i).some((u) => Math.abs(u.price - t.price) / t.price < 0.005)
          );
          const n3 = uq.slice(0, 3);
          if (n3.length === 0) return null;
          return (
            <div className="flex items-center gap-2">
              <span className="inline-block h-2 w-2 rounded-full bg-green-400" />
              <span className="text-[#a0a0a0]">
                {n3.map((t, i) => (
                  <span key={i}>
                    {i > 0 && " → "}
                    <span className="text-[#c0c0c0]">T{i + 1}:</span>{" "}
                    <span className={`font-mono ${i < 2 ? "text-green-400" : "text-green-400/60"}`}>${t.price.toFixed(2)}</span>
                    <span className="text-[#666] ml-0.5">({t.label})</span>
                  </span>
                ))}
              </span>
            </div>
          );
        })()}
      </div>
      {/* Center: prices */}
      <div className="flex gap-4 text-center text-xs">
        <div>
          <p className="text-[#666]">ATH</p>
          <p className="font-mono font-medium text-[#e6e6e6]">${c.ath.toFixed(2)}</p>
          <p className="text-[10px] text-[#555]">{fmtYear(c.athYear)}</p>
        </div>
        <div>
          <p className="text-[#666]">Low</p>
          <p className="font-mono font-medium text-red-400">${c.low.toFixed(2)}</p>
          <p className="text-[10px] text-[#555]">{fmtYear(c.lowYear)}</p>
        </div>
        <div>
          <p className="text-[#666]">Current</p>
          <p className="font-mono font-medium text-green-400">${c.current.toFixed(2)}</p>
        </div>
      </div>
      {/* Right: sparkline + fib bar */}
      <div className="flex flex-col items-center gap-1">
        {c.series && (
          <EWSparkline
            series={c.series}
            athIdx={c.athIdx}
            lowIdx={c.lowIdx}
            fibLevels={c.fibAnalysis?.levels}
            waveLabels={c.waveCount?.waves}
            width={160}
            height={40}
          />
        )}
        {c.fibAnalysis && (
          <EWFibBar retracementDepth={c.fibAnalysis.retracementDepth} extensions={c.fibAnalysis.extensions} width={160} height={18} />
        )}
      </div>
    </div>
  );
}

function FindingRow({
  dot,
  dotCss,
  label,
  value,
}: {
  dot: "pass" | "warn" | "fail";
  dotCss: Record<string, string>;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-start gap-2 text-xs">
      <span className={`mt-1 inline-block h-2 w-2 shrink-0 rounded-full ${dotCss[dot]}`} />
      <span className="text-[#a0a0a0]">
        <span className="text-[#c0c0c0]">{label}:</span> {value}
      </span>
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-lg border border-[#2a2a2a] bg-[#1a1a1a] p-3">
      <div className="mb-1 flex items-center gap-1.5">
        {icon}
        <p className="text-xs text-[#a0a0a0]">{label}</p>
      </div>
      <p className="text-xl font-bold text-white">{value}</p>
    </div>
  );
}

// ── Grouping helper ──

function groupCandidates(
  candidates: EnhancedScoredCandidate[],
  groupKey: GroupKey
): { groupLabel: string; items: EnhancedScoredCandidate[] }[] {
  if (groupKey === "none") {
    return [{ groupLabel: "__all__", items: candidates }];
  }

  const map = new Map<string, EnhancedScoredCandidate[]>();
  for (const c of candidates) {
    let key: string;
    switch (groupKey) {
      case "sector":
        key = c.sector ?? "Other";
        break;
      case "confidence":
        key = c.confidenceTier;
        break;
      default:
        key = "All";
    }
    const arr = map.get(key) ?? [];
    arr.push(c);
    map.set(key, arr);
  }

  const groups = Array.from(map.entries()).map(([groupLabel, items]) => ({
    groupLabel,
    items,
  }));

  // Confidence groups: fixed semantic order (high → probable → speculative)
  if (groupKey === "confidence") {
    const order: Record<string, number> = { high: 0, probable: 1, speculative: 2 };
    groups.sort((a, b) => (order[a.groupLabel] ?? 99) - (order[b.groupLabel] ?? 99));
  } else {
    // Other groups: sort by item count (most first)
    groups.sort((a, b) => b.items.length - a.items.length);
  }

  return groups;
}
