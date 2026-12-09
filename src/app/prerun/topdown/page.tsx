"use client";

import { useState, useEffect, useCallback } from "react";
import { Loader2, RefreshCw, Info } from "lucide-react";
import Link from "next/link";
import { TableErrorBoundary } from "@/components/table-error-boundary";
import { fmtNum } from "@/lib/daily-format";
import { isFocusTicker } from "@/data/focus-list";
import { TOP_DOWN_STAGES } from "@/lib/topdown/types";
import type { TopDownResult, TopDownCandidate, IndustryGate, TopDownStage } from "@/lib/topdown/types";

const STAGE_LABEL: Record<TopDownStage, string> = {
  SECTOR: "Sector > SPY",
  INDUSTRY: "Industry > sector",
  STOCK_RS: "Stock > industry",
  SETUP: "Setup",
  EXPANSION: "Vol + RS expanding",
  RISK: "Clean risk",
};

const SETUP_COLOR: Record<string, string> = {
  BREAKOUT: "text-emerald-400 bg-emerald-500/10 border-emerald-500/30",
  RECLAIM: "text-sky-400 bg-sky-500/10 border-sky-500/30",
  COIL: "text-amber-400 bg-amber-500/10 border-amber-500/30",
};

function Pill({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${className}`}>
      {children}
    </span>
  );
}

/** A rung's verdict. Grey — never red — when the rung could not be measured. */
function RungCell({ rel, pass, complete }: { rel: number | null; pass: boolean; complete: boolean }) {
  if (!complete) return <span className="text-[#555]" title="Not measurable">n/a</span>;
  return (
    <span className={pass ? "text-emerald-400" : "text-[#888]"}>
      {rel !== null && rel > 0 ? "+" : ""}
      {fmtNum(rel, 2)}
    </span>
  );
}

function CandidateRow({ c }: { c: TopDownCandidate }) {
  const focus = isFocusTicker(c.symbol);
  return (
    <tr className="border-b border-[#1f1f1f] hover:bg-[#161616]">
      <td className="px-3 py-2 whitespace-nowrap">
        <span className="font-semibold text-white">{c.symbol}</span>
        {focus && <span className="ml-1 text-amber-400" title="Focus list">★</span>}
        <div className="text-[10px] text-[#666] truncate max-w-[150px]">{c.name}</div>
      </td>
      <td className="px-3 py-2 text-[11px] text-[#a0a0a0] whitespace-nowrap">
        {c.chain.industryEtf} <span className="text-[#555]">→</span> {c.chain.sectorEtf}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{fmtNum(c.price, 2)}</td>
      <td className="px-3 py-2 text-right tabular-nums">
        <RungCell rel={c.stock.rel} pass={c.stock.pass} complete={c.stock.complete} />
      </td>
      <td className="px-3 py-2">
        {c.setup.kind ? (
          <Pill className={SETUP_COLOR[c.setup.kind]}>{c.setup.kind}</Pill>
        ) : (
          <span className="text-[#555] text-[11px]">{c.setup.complete ? "none" : "n/a"}</span>
        )}
        {c.setup.kind === "BREAKOUT" && (
          <span className="ml-1 text-[10px] text-[#666]">{fmtNum(c.setup.pctFromBreakoutHigh, 1)}%</span>
        )}
        {c.setup.kind === "RECLAIM" && c.setup.barsSinceReclaim !== null && (
          <span className="ml-1 text-[10px] text-[#666]">{c.setup.barsSinceReclaim}b</span>
        )}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        <span className={c.expansion.volumePass ? "text-emerald-400" : "text-[#888]"}>
          {fmtNum(c.expansion.volExpansion, 2)}x
        </span>
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        <span className={c.expansion.rsPass ? "text-emerald-400" : "text-[#888]"}>
          {fmtNum(c.expansion.rsSlope, 2)}
        </span>
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{fmtNum(c.risk.stop, 2)}</td>
      <td className="px-3 py-2 text-right tabular-nums">
        <span className={c.risk.stopPass ? "text-emerald-400" : "text-[#888]"}>
          {fmtNum(c.risk.riskAtr, 2)}
        </span>
        <span className="text-[10px] text-[#666]"> / {fmtNum(c.risk.riskPct, 1)}%</span>
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        <span className={c.risk.atrPass ? "text-[#a0a0a0]" : "text-[#888]"}>{fmtNum(c.risk.atrPct, 2)}%</span>
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        <span className={c.risk.extensionPass ? "text-[#a0a0a0]" : "text-amber-400"}>
          {fmtNum(c.risk.atrAboveSma20, 2)}
        </span>
      </td>
      <td className="px-3 py-2">
        {c.failedAt ? (
          <Pill className="text-[#888] bg-[#1a1a1a] border-[#2a2a2a]">
            {STAGE_LABEL[c.failedAt as TopDownStage] ?? c.failedAt}
          </Pill>
        ) : (
          <Pill className="text-emerald-400 bg-emerald-500/10 border-emerald-500/30">all six</Pill>
        )}
      </td>
    </tr>
  );
}

function CandidateTable({ rows }: { rows: TopDownCandidate[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-[#2a2a2a]">
      <table className="w-full text-xs">
        <thead className="bg-[#111] text-[10px] uppercase tracking-wider text-[#666]">
          <tr>
            <th className="px-3 py-2 text-left">Ticker</th>
            <th className="px-3 py-2 text-left">Chain</th>
            <th className="px-3 py-2 text-right">Price</th>
            <th className="px-3 py-2 text-right" title="20d relative return vs the industry ETF">
              vs Ind
            </th>
            <th className="px-3 py-2 text-left">Setup</th>
            <th className="px-3 py-2 text-right" title="5d average volume / 50d average volume">
              Vol
            </th>
            <th className="px-3 py-2 text-right" title="Slope of the RS line vs the industry, % per bar">
              RS slope
            </th>
            <th className="px-3 py-2 text-right" title="Most recent confirmed swing low">
              Stop
            </th>
            <th className="px-3 py-2 text-right" title="Distance to stop in ATRs / as % of price">
              Risk
            </th>
            <th className="px-3 py-2 text-right">ATR%</th>
            <th className="px-3 py-2 text-right" title="ATRs above the 20d SMA — extension">
              Ext
            </th>
            <th className="px-3 py-2 text-left">Stopped at</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <CandidateRow key={`${c.symbol}-${c.chain.industryEtf}`} c={c} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Rungs 1-2 for every industry, open or not — the cascade, not just its survivors. */
function CascadeTable({ gates }: { gates: IndustryGate[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-[#2a2a2a]">
      <table className="w-full text-xs">
        <thead className="bg-[#111] text-[10px] uppercase tracking-wider text-[#666]">
          <tr>
            <th className="px-3 py-2 text-left">Industry</th>
            <th className="px-3 py-2 text-left">Sector</th>
            <th className="px-3 py-2 text-right" title="Sector 20d relative return vs SPY">
              Sector vs SPY
            </th>
            <th className="px-3 py-2 text-right" title="Industry 20d relative return vs its sector">
              Ind vs sector
            </th>
            <th className="px-3 py-2 text-center">Open</th>
            <th className="px-3 py-2 text-right">Members</th>
            <th className="px-3 py-2 text-right">Screened</th>
          </tr>
        </thead>
        <tbody>
          {gates.map((g) => (
            <tr
              key={g.industryEtf}
              className={`border-b border-[#1f1f1f] ${g.open ? "bg-emerald-500/[0.04]" : ""}`}
            >
              <td className="px-3 py-2">
                <span className="font-semibold text-white">{g.industryEtf}</span>
                <span className="ml-1.5 text-[10px] text-[#666]">{g.industryName}</span>
              </td>
              <td className="px-3 py-2 text-[#a0a0a0]">{g.sectorEtf}</td>
              <td className="px-3 py-2 text-right tabular-nums">
                <RungCell rel={g.sector.rel} pass={g.sector.pass} complete={g.sector.complete} />
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                <RungCell rel={g.industry.rel} pass={g.industry.pass} complete={g.industry.complete} />
              </td>
              <td className="px-3 py-2 text-center">
                {g.open ? <span className="text-emerald-400">open</span> : <span className="text-[#555]">—</span>}
              </td>
              <td className="px-3 py-2 text-right tabular-nums text-[#a0a0a0]">{g.memberCount}</td>
              <td className="px-3 py-2 text-right tabular-nums text-[#a0a0a0]">{g.screenedCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function TopDownPage() {
  const [data, setData] = useState<(TopDownResult & { focusOnly?: boolean }) | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [focusOnly, setFocusOnly] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // The spinner is turned on by whatever the user did, not by the effect. `loading` starts
  // true for the mount fetch, and every handler below sets it before bumping a dependency —
  // so this effect only touches state after an await.
  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const params = new URLSearchParams();
        if (focusOnly) params.set("focus", "true");
        if (showAll) params.set("all", "true");
        const res = await fetch(`/api/topdown?${params.toString()}`);
        const json = await res.json();
        if (cancelled) return;
        if (!res.ok) throw new Error(json.error ?? "Request failed");
        setData(json);
        setError(null);
      } catch (e) {
        // A superseded request must not overwrite the newer one's result or its error.
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to run the screen");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [focusOnly, showAll, reloadKey]);

  const rerun = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  const d = data?.diagnostics;

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white">Top-Down Screen</h1>
          <p className="mt-1 text-xs text-[#666] max-w-2xl">
            Six conditions, all required: sector beats SPY, industry beats the sector, stock beats its
            industry ETF, a setup is present (breakout / reclaim / coil), volume and relative strength
            are both expanding, and the risk level is clean rather than extended.
          </p>
        </div>
        <Link href="/prerun" className="text-sm text-[#666] hover:text-white transition-colors">
          ← Scanners
        </Link>
      </div>

      <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-3 flex gap-2">
        <Info className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
        <p className="text-[11px] text-[#c0c0c0]">
          <span className="font-semibold text-amber-400">Not calibrated.</span> Every threshold is a
          stated starting point — no forward-return study stands behind this screen yet, so a pass is
          evidence the six conditions hold, not evidence of an edge. Ordering is by relative strength
          against the industry, which is a display order and not a score.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => {
            setLoading(true);
            setFocusOnly((v) => !v);
          }}
          className={`rounded px-2.5 py-1.5 text-xs font-medium border transition-colors ${
            focusOnly
              ? "bg-amber-500/10 text-amber-400 border-amber-500/30"
              : "bg-[#1a1a1a] text-[#a0a0a0] border-[#2a2a2a] hover:text-white"
          }`}
        >
          ★ Focus only
        </button>
        <button
          onClick={() => {
            setLoading(true);
            setShowAll((v) => !v);
          }}
          className={`rounded px-2.5 py-1.5 text-xs font-medium border transition-colors ${
            showAll
              ? "bg-sky-500/10 text-sky-400 border-sky-500/30"
              : "bg-[#1a1a1a] text-[#a0a0a0] border-[#2a2a2a] hover:text-white"
          }`}
          title="Show every screened name with its readings, including rejections"
        >
          Show rejections
        </button>
        <button
          onClick={rerun}
          disabled={loading}
          className="rounded px-2.5 py-1.5 text-xs font-medium border bg-[#1a1a1a] text-[#a0a0a0] border-[#2a2a2a] hover:text-white disabled:opacity-50 flex items-center gap-1.5"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          Re-run
        </button>
        {d && (
          <span className="text-[11px] text-[#666]">
            {d.sectorsPassing}/{d.sectorsChecked} sectors beat SPY · {d.industriesOpen}/
            {d.industriesChecked} industries open · {d.stocksScreened} stocks screened
          </span>
        )}
      </div>

      {loading && !data && (
        <div className="flex justify-center py-16">
          <Loader2 className="h-8 w-8 animate-spin text-[#666]" />
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/[0.06] p-4">
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      {data && (
        <>
          <section className="space-y-2">
            <div className="flex items-baseline gap-2">
              <h2 className="text-sm font-semibold text-white">
                Qualified <span className="text-[#666]">({data.qualified.length})</span>
              </h2>
              <span className="text-[10px] text-[#666]">all six conditions</span>
            </div>
            {data.qualified.length > 0 ? (
              <TableErrorBoundary>
                <CandidateTable rows={data.qualified} />
              </TableErrorBoundary>
            ) : (
              <div className="rounded-lg border border-[#2a2a2a] bg-[#111] p-4">
                <p className="text-sm text-[#a0a0a0]">Nothing cleared all six conditions.</p>
                {d && (
                  <p className="mt-1 text-[11px] text-[#666]">
                    Where the {d.stocksScreened} screened names stopped:{" "}
                    {Object.entries(d.failedAtCounts)
                      .sort((a, b) => b[1] - a[1])
                      .map(([k, v]) => `${STAGE_LABEL[k as TopDownStage] ?? k} ${v}`)
                      .join(" · ")}
                  </p>
                )}
              </div>
            )}
          </section>

          <section className="space-y-2">
            <div className="flex items-baseline gap-2">
              <h2 className="text-sm font-semibold text-white">
                One condition away <span className="text-[#666]">({data.nearMisses.length})</span>
              </h2>
              <span className="text-[10px] text-[#666]">
                five of six — the &quot;Stopped at&quot; column is the single fact to wait for
              </span>
            </div>
            {data.nearMisses.length > 0 ? (
              <TableErrorBoundary>
                <CandidateTable rows={data.nearMisses} />
              </TableErrorBoundary>
            ) : (
              <p className="text-xs text-[#666]">None.</p>
            )}
          </section>

          {showAll && data.allScreened && (
            <section className="space-y-2">
              <div className="flex items-baseline gap-2">
                <h2 className="text-sm font-semibold text-white">
                  Every screened name <span className="text-[#666]">({data.allScreened.length})</span>
                </h2>
                <span className="text-[10px] text-[#666]">rejections included, so thresholds can be argued with</span>
              </div>
              <TableErrorBoundary>
                <CandidateTable rows={data.allScreened} />
              </TableErrorBoundary>
            </section>
          )}

          <section className="space-y-2">
            <div className="flex items-baseline gap-2">
              <h2 className="text-sm font-semibold text-white">The cascade</h2>
              <span className="text-[10px] text-[#666]">
                rungs 1-2 for every industry — stock charts are only fetched below an open one
              </span>
            </div>
            <TableErrorBoundary>
              <CascadeTable gates={data.industries} />
            </TableErrorBoundary>
          </section>

          {d && (
            <section className="rounded-lg border border-[#2a2a2a] bg-[#111] p-3 space-y-1.5">
              <h3 className="text-[10px] uppercase tracking-wider text-[#666]">Coverage</h3>
              <p className="text-[11px] text-[#a0a0a0]">
                {d.chartsFetched} charts fetched · benchmark {data.benchmark} · as of {data.asOf}
                {d.truncated && <span className="text-amber-400"> · truncated on time budget</span>}
              </p>
              {d.sectorsWithoutIndustries.length > 0 && (
                <p className="text-[11px] text-[#666]">
                  <span className="text-[#888]">No industry basket beneath:</span>{" "}
                  {d.sectorsWithoutIndustries.join(", ")} — names in these sectors can never qualify,
                  because rung 2 has nothing to evaluate. That is a gap in the basket lists, not a
                  verdict on those stocks.
                </p>
              )}
              {d.industriesWithoutMembers.length > 0 && (
                <p className="text-[11px] text-[#666]">
                  <span className="text-[#888]">Industry ETFs with no member list:</span>{" "}
                  {d.industriesWithoutMembers.join(", ")} — scored as baskets elsewhere, but no stock
                  can be screened against them here.
                </p>
              )}
              <p className="text-[11px] text-[#666]">
                Conditions, in evaluation order:{" "}
                {TOP_DOWN_STAGES.map((s) => STAGE_LABEL[s]).join(" → ")}
              </p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
