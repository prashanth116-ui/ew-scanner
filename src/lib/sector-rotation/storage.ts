/**
 * Client-side localStorage cache for sector rotation data.
 * 4-hour TTL. Mirrors prerun/storage.ts pattern.
 */

import type { SectorRotationResult } from "./types";

const STORAGE_KEY = "quantradar-sector-rotation";
const TTL = 4 * 60 * 60 * 1000; // 4 hours

/**
 * Exported for the pages that only READ this cache and never fetch it (the
 * sector-rotation panels on /, /prerun and /squeeze). `savedAt` sits at the top
 * level of the stored entry, so `getCacheAge()` reads it and `StalenessLabel`
 * can show the age against the same TTL this module enforces.
 */
export const SECTOR_ROTATION_CACHE_KEY = STORAGE_KEY;
export const SECTOR_ROTATION_TTL_MS = TTL;
const SCHEMA_VERSION = 9; // Bump when SectorRotationResult shape changes (9 = leadershipBasketScores)

interface CachedRotation {
  data: SectorRotationResult;
  savedAt: number;
  version?: number;
}

function isClient(): boolean {
  return typeof window !== "undefined";
}

export function loadSectorRotation(): SectorRotationResult | null {
  if (!isClient()) return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as CachedRotation;
    if ((cached.version ?? 0) < SCHEMA_VERSION || Date.now() - cached.savedAt > TTL) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return cached.data;
  } catch {
    return null;
  }
}

export function saveSectorRotation(data: SectorRotationResult): void {
  if (!isClient()) return;
  try {
    const cached: CachedRotation = { data, savedAt: Date.now(), version: SCHEMA_VERSION };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cached));
  } catch {
    // localStorage quota exceeded or stringify failure — ignore
  }
}
