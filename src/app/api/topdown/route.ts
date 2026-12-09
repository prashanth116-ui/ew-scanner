import { NextRequest, NextResponse } from "next/server";
import { rateLimit, getClientKey } from "@/lib/rate-limit";
import { logError } from "@/lib/error-logger";
import { runTopDownScreen } from "@/lib/topdown/engine";

export const maxDuration = 300;

/** Leave headroom under maxDuration so a truncated run still returns what it has. */
const TIME_BUDGET_MS = 240_000;

/**
 * GET /api/topdown?focus=true
 *
 * Top-down relative-strength screen. Six conditions, all required — see
 * `src/lib/topdown/screen.ts`.
 *
 * `?focus=true` restricts candidates to FOCUS_LIST, which is the faster and usually more
 * useful run: the same cascade over the 109 names actually traded rather than all 567
 * basket members.
 *
 * `?all=true` adds `allScreened` — every name with its full readings, including the
 * rejections. Diagnostic: it is how the thresholds get argued with rather than tuned
 * against the only visible number, which is how many names came back.
 */
export async function GET(request: NextRequest) {
  const rl = rateLimit(`topdown:${getClientKey(request)}`, 5, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded" },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
    );
  }

  try {
    const focusOnly = request.nextUrl.searchParams.get("focus") === "true";
    const includeAll = request.nextUrl.searchParams.get("all") === "true";
    const result = await runTopDownScreen({
      focusOnly,
      includeAll,
      deadlineMs: Date.now() + TIME_BUDGET_MS,
    });

    return NextResponse.json(
      { ...result, focusOnly },
      { headers: { "Cache-Control": "s-maxage=300, stale-while-revalidate=120" } },
    );
  } catch (err) {
    logError("api/topdown", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Top-down screen failed" },
      { status: 502 },
    );
  }
}
