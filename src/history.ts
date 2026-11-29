// Per-minute DeepSeek snapshots: each record keeps the spend of its minute and the last known balance.
// The API exposes the balance alone, so the spend is derived from the balance drop between samples.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { Bounds, PaceLevel } from './usage';

import { getConfigDir } from './config';

export const MS_MINUTE = 60000;
export const KEEP_MINUTES = 60;
export const MIN_RATE_MINUTES = 10;

/** Spend of one minute and the last balance known in it. */
export interface Snapshot {
  t: number;
  spent: number;
  total: number;
  topUp?: true;
}

/** Spend speed over the stored window. */
export interface Rate {
  perHour: number;
  spent: number;
  minutes: number;
  samples: number;
}

/** Gap between the hourly speed and the hourly limit. */
export interface SpeedGap {
  above: number;
  percent: number;
}

export function getHistoryPath(): string {
  const file = join(getConfigDir(), 'history.json');

  return file;
}

function isSnapshot(value: unknown): value is Snapshot {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const snapshot = value as Record<string, unknown>;
  const finite = Number.isFinite(snapshot.t) && Number.isFinite(snapshot.spent) && Number.isFinite(snapshot.total);
  const valid = finite && Number(snapshot.spent) >= 0;

  return valid;
}

/** Stored records; an empty list when the file is missing or malformed. */
export function readHistory(): Snapshot[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(getHistoryPath(), 'utf8'));

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter(isSnapshot);
  } catch {
    return []; // missing or malformed file means "no history yet"
  }
}

/** Writes through a temporary file in the same directory, so a crash cannot leave a truncated history. */
export function writeHistory(snapshots: Snapshot[]): void {
  const file = getHistoryPath();
  const temp = `${file}.tmp`;

  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(temp, `${JSON.stringify(snapshots)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

/** Drops the stored records, for example when the measured account changes. */
export function clearHistory(): void {
  rmSync(getHistoryPath(), { force: true });
}

function roundSpend(value: number): number {
  const rounded = Math.round(value * 1e6) / 1e6;

  return rounded;
}

/**
 * Writes one record per minute slot, the last value of the minute wins. A top-up only lifts `total`:
 * the spend already accumulated in this minute stays as it is.
 *
 * @returns whether the history changed and needs writing
 */
export function recordSample(snapshots: Snapshot[], total: number, now = Date.now()): boolean {
  const slot = Math.floor(now / MS_MINUTE) * MS_MINUTE;
  const last = snapshots[snapshots.length - 1];
  const delta = last ? last.total - total : 0;
  const spent = delta > 0 ? delta : 0;
  const topUp = delta < 0;

  if (last && last.t === slot) {
    if (last.total === total) {
      return false;
    }

    last.spent = roundSpend(last.spent + spent);
    last.total = total;

    if (topUp) {
      last.topUp = true;
    }

    return true;
  }

  const snapshot: Snapshot = {
    t: slot,
    spent: roundSpend(spent),
    total,
  };

  if (topUp) {
    snapshot.topUp = true;
  }

  snapshots.push(snapshot);

  return true;
}

/** Records of the last `KEEP_MINUTES` minutes. */
export function pruneHistory(snapshots: Snapshot[], now = Date.now()): Snapshot[] {
  const cutoff = now - KEEP_MINUTES * MS_MINUTE;
  const kept = snapshots.filter((snapshot) => snapshot.t >= cutoff);

  return kept;
}

/** Spend speed over the stored window: the summed per-minute spend divided by the hours it covers. */
export function getRate(snapshots: Snapshot[]): Rate | null {
  if (snapshots.length < 2) {
    return null;
  }

  const first = snapshots[0];
  const last = snapshots[snapshots.length - 1];
  const minutes = (last.t - first.t) / MS_MINUTE;

  if (minutes < MIN_RATE_MINUTES) {
    return null;
  }

  // The first record's spend belongs to the minute before the window starts.
  const spent = snapshots.slice(1).reduce((sum, snapshot) => sum + snapshot.spent, 0);
  const perHour = spent / (minutes / 60);

  return {
    perHour,
    spent,
    minutes,
    samples: snapshots.length,
  };
}

/** How far the hourly speed is from the hourly limit, in dollars and in percent of that limit. */
export function calculateSpeedGap(spentPerHour: number, hourlyLimit: number): SpeedGap | null {
  if (!Number.isFinite(hourlyLimit) || hourlyLimit <= 0) {
    return null;
  }

  const above = spentPerHour - hourlyLimit;
  const percent = (above / hourlyLimit) * 100;

  return {
    above,
    percent,
  };
}

/**
 * Hourly speed against the hourly limit: below `yellowFrom` of the limit the speed is normal,
 * `yellowFrom..redFrom` is yellow, past `redFrom` is red.
 */
export function calculatePaceLevel(
  spentPerHour: number,
  hourlyLimit: number,
  bounds: Bounds | null | undefined,
): PaceLevel | null {
  if (!Number.isFinite(hourlyLimit) || hourlyLimit <= 0) {
    return null;
  }

  if (!Number.isFinite(bounds?.yellowFrom) || !Number.isFinite(bounds?.redFrom) || (bounds?.redFrom ?? 0) <= (bounds?.yellowFrom ?? 0)) {
    return null;
  }

  // Micro-dollar rounding keeps exact bound hits (0.7, 1.3 of the limit) inside the yellow band.
  const spent = Math.round(spentPerHour * 1e6);
  const yellowFrom = Math.round(hourlyLimit * (bounds?.yellowFrom ?? 0) * 1e6);
  const redFrom = Math.round(hourlyLimit * (bounds?.redFrom ?? 0) * 1e6);

  if (spent > redFrom) {
    return 'red';
  }

  if (spent >= yellowFrom) {
    return 'yellow';
  }

  return 'green';
}
