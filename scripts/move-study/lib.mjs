/**
 * Shared helpers for the big-move precursor study.
 *
 * Indicator semantics MIRROR src/lib/prerun/data.ts deliberately, including its
 * quirks: ATR is a SIMPLE moving average of true range (not Wilder), RSI IS
 * Wilder. If this file and the app ever disagree, this file is the one that is
 * wrong — see README.
 */
import { mkdirSync } from "node:fs";

export const DATA = (f) => new URL(`./data/${f}`, import.meta.url);
export const BARS_DIR = new URL("./data/bars/", import.meta.url);
export const ensureData = () => mkdirSync(new URL("./data/", import.meta.url), { recursive: true });

// ── dates ──
export const iso = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);
/** Index of the last bar at or before an ISO date; -1 if none. */
export function indexAtOrBefore(ts, isoDate) {
  let lo = -1;
  for (let i = 0; i < ts.length; i++) { if (iso(ts[i]) <= isoDate) lo = i; else break; }
  return lo;
}

// ── basic stats ──
export const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
export const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const quantile = (a, q) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (pos - lo);
};
export const pct = (n, d) => (d > 0 ? (100 * n) / d : null);

// ── indicators (index-addressable: value AT bar i, using bars <= i only) ──
export function smaArr(vals, period) {
  const out = new Array(vals.length).fill(null);
  let sum = 0;
  for (let i = 0; i < vals.length; i++) {
    sum += vals[i];
    if (i >= period) sum -= vals[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}
export function emaArr(vals, period) {
  const out = new Array(vals.length).fill(null);
  const k = 2 / (period + 1);
  let prev = null;
  for (let i = 0; i < vals.length; i++) {
    prev = prev === null ? vals[i] : vals[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}
export const trueRange = (h, l, prevC) => Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC));
/** Simple MA of TR — mirrors calcATRArray in data.ts (NOT Wilder). */
export function atrArr(h, l, c, period) {
  const trs = [h[0] - l[0]];
  for (let i = 1; i < c.length; i++) trs.push(trueRange(h[i], l[i], c[i - 1]));
  return smaArr(trs, period);
}
/** Wilder RSI at every bar — mirrors calcRSI's smoothing, evaluated incrementally. */
export function rsiArr(c, period = 14) {
  const out = new Array(c.length).fill(null);
  if (c.length < period + 1) return out;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) { const d = c[i] - c[i - 1]; if (d > 0) ag += d; else al -= d; }
  ag /= period; al /= period;
  out[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period;
    al = (al * (period - 1) + (d < 0 ? -d : 0)) / period;
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}
export function obvArr(c, v) {
  const out = new Array(c.length).fill(0);
  for (let i = 1; i < c.length; i++) {
    out[i] = out[i - 1] + (c[i] > c[i - 1] ? v[i] : c[i] < c[i - 1] ? -v[i] : 0);
  }
  return out;
}

/**
 * N-bar pivots. A pivot high at i needs `n` bars either side strictly lower.
 * Mirrors the transition scanner's default 3-bar pivots. Strictness matters:
 * accepting ties makes every bar of a flat stretch a pivot (the top-down
 * screen records that trap).
 */
export function pivots(h, l, n = 3) {
  const highs = [], lows = [];
  for (let i = n; i < h.length - n; i++) {
    let isH = true, isL = true;
    for (let k = 1; k <= n; k++) {
      if (!(h[i] > h[i - k] && h[i] > h[i + k])) isH = false;
      if (!(l[i] < l[i - k] && l[i] < l[i + k])) isL = false;
    }
    if (isH) highs.push({ i, v: h[i] });
    if (isL) lows.push({ i, v: l[i] });
  }
  return { highs, lows };
}
/** Pivots confirmed as of bar `upTo` — a pivot at i is only known at i+n. */
export const pivotsAsOf = (pv, upTo, n = 3) => ({
  highs: pv.highs.filter((p) => p.i + n <= upTo),
  lows: pv.lows.filter((p) => p.i + n <= upTo),
});

export const sum = (a) => a.reduce((x, y) => x + y, 0);
export const last = (a) => a[a.length - 1];
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
