import * as assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Bounds } from './usage';
import type { Snapshot } from './history';

import {
  KEEP_MINUTES,
  MS_MINUTE,
  calculatePaceLevel,
  calculateSpeedGap,
  clearHistory,
  getHistoryPath,
  getRate,
  pruneHistory,
  readHistory,
  recordSample,
  writeHistory,
} from './history';

// The history lives under the configuration directory, so the tests own a temporary one.
const configRoot = mkdtempSync(join(tmpdir(), 'ai-balance-history-'));

process.env.XDG_CONFIG_HOME = configRoot;

const T0 = Date.parse('2026-11-28T10:00:00Z');

const SPEED_BOUNDS: Bounds = {
  yellowFrom: 0.7,
  redFrom: 1.3,
};

test('recordSample stores the spend of the minute, not the balance', () => {
  const snapshots: Snapshot[] = [];

  recordSample(snapshots, 10, T0); // first sample: nothing to compare with

  assert.deepEqual(snapshots, [
    {
      t: T0,
      spent: 0,
      total: 10,
    },
  ]);

  recordSample(snapshots, 9.5, T0 + 10000);

  assert.deepEqual(snapshots, [
    {
      t: T0,
      spent: 0.5,
      total: 9.5,
    },
  ]);

  recordSample(snapshots, 9.2, T0 + 20000);

  assert.equal(snapshots[0].spent, 0.8); // 0.5 then 0.3 more in the same minute
  assert.equal(snapshots[0].total, 9.2);
});

test('recordSample skips the write when the balance did not move', () => {
  const snapshots: Snapshot[] = [];

  recordSample(snapshots, 10, T0);
  const changed = recordSample(snapshots, 10, T0 + 10000);

  assert.equal(changed, false);
  assert.equal(snapshots.length, 1);
});

test('a top-up lifts the total and keeps the spend of the minute', () => {
  const snapshots: Snapshot[] = [];

  recordSample(snapshots, 10, T0);
  recordSample(snapshots, 9, T0 + 10000); // spent 1
  recordSample(snapshots, 29, T0 + 20000); // topped up 20

  assert.deepEqual(snapshots, [
    {
      t: T0,
      spent: 1,
      total: 29,
      topUp: true,
    },
  ]);
});

test('a new minute starts a new record and counts its own spend', () => {
  const snapshots: Snapshot[] = [];

  recordSample(snapshots, 10, T0);
  recordSample(snapshots, 9.5, T0 + 10000);
  recordSample(snapshots, 9, T0 + MS_MINUTE);

  assert.deepEqual(snapshots.map((snapshot) => snapshot.spent), [0.5, 0.5]);
  assert.equal(snapshots.length, 2);
});

test('pruneHistory keeps only the last KEEP_MINUTES minutes', () => {
  const now = Date.parse('2026-11-28T10:00:00Z');
  const snapshots: Snapshot[] = [
    {
      t: now - (KEEP_MINUTES + 1) * MS_MINUTE,
      spent: 1,
      total: 5,
    },
    {
      t: now - (KEEP_MINUTES - 1) * MS_MINUTE,
      spent: 1,
      total: 4,
    },
    {
      t: now,
      spent: 1,
      total: 3,
    },
  ];

  assert.deepEqual(pruneHistory(snapshots, now).map((snapshot) => snapshot.total), [4, 3]);
});

test('getRate spreads the window spend over the hours it covers', () => {
  const snapshots: Snapshot[] = [];

  for (let minute = 0; minute <= 60; minute++) {
    snapshots.push({
      t: T0 + minute * MS_MINUTE,
      spent: 0.001,
      total: 10 - 0.001 * minute,
    });
  }

  const rate = getRate(snapshots);

  // 60 minutes of records hold 0.06 of spend, the first record's minute is not counted.
  assert.ok(rate);
  assert.equal(rate.spent.toFixed(3), '0.060');
  assert.equal(rate.minutes, 60);
  assert.equal(rate.perHour.toFixed(2), '0.06');
  assert.equal(rate.samples, 61);
});

test('getRate ignores a top-up instead of reading it as negative spend', () => {
  const snapshots: Snapshot[] = [];
  let total = 10;

  for (let minute = 0; minute < 30; minute++) {
    const topUp = minute === 20;

    if (topUp) {
      total = 30;
    }

    const snapshot: Snapshot = {
      t: T0 + minute * MS_MINUTE,
      spent: topUp ? 0 : 0.01,
      total,
    };

    if (topUp) {
      snapshot.topUp = true;
    }

    snapshots.push(snapshot);

    total -= 0.01;
  }

  const rate = getRate(snapshots);

  // The rate spans the whole stored window: 28 minutes with 0.01 each over 29 minutes.
  assert.ok(rate);
  assert.equal(rate.spent.toFixed(2), '0.28');
  assert.equal(rate.perHour.toFixed(2), '0.58');
});

test('getRate stays null until ten minutes of records exist', () => {
  const short: Snapshot[] = [
    {
      t: T0,
      spent: 0,
      total: 5,
    },
    {
      t: T0 + 5 * MS_MINUTE,
      spent: 0.1,
      total: 4.9,
    },
  ];
  const long: Snapshot[] = [
    {
      t: T0,
      spent: 0,
      total: 5,
    },
    {
      t: T0 + 10 * MS_MINUTE,
      spent: 0.1,
      total: 4.9,
    },
  ];
  const rate = getRate(long);

  assert.equal(getRate([]), null);
  assert.equal(
    getRate([
      {
        t: T0,
        spent: 0,
        total: 5,
      },
    ]),
    null,
  );
  assert.equal(getRate(short), null);
  assert.ok(rate);
  assert.equal(rate.perHour.toFixed(2), '0.60');
});

test('calculateSpeedGap measures the speed against the hourly limit', () => {
  const above = calculateSpeedGap(0.24, 0.2);
  const below = calculateSpeedGap(0.12, 0.2);

  assert.ok(above);
  assert.ok(below);
  assert.equal(above.above.toFixed(2), '0.04');
  assert.equal(above.percent.toFixed(1), '20.0');
  assert.equal(below.above.toFixed(2), '-0.08');
  assert.equal(below.percent.toFixed(1), '-40.0');
  assert.equal(calculateSpeedGap(0.24, 0), null);
});

test('calculatePaceLevel compares hourly speed with the hourly limit', () => {
  // $0.20 per hour: yellow from 70% of the limit ($0.14), red above 130% ($0.26).
  assert.equal(calculatePaceLevel(0.4, 0.2, SPEED_BOUNDS), 'red');
  assert.equal(calculatePaceLevel(0.27, 0.2, SPEED_BOUNDS), 'red');
  assert.equal(calculatePaceLevel(0.26, 0.2, SPEED_BOUNDS), 'yellow');
  assert.equal(calculatePaceLevel(0.2, 0.2, SPEED_BOUNDS), 'yellow');
  assert.equal(calculatePaceLevel(0.14, 0.2, SPEED_BOUNDS), 'yellow');
  assert.equal(calculatePaceLevel(0.13, 0.2, SPEED_BOUNDS), 'green');
  assert.equal(calculatePaceLevel(0, 0.2, SPEED_BOUNDS), 'green');
});

test('calculatePaceLevel honours custom bounds and rejects unusable ones', () => {
  const strict: Bounds = {
    yellowFrom: 0.2,
    redFrom: 0.5,
  };
  const reversed: Bounds = {
    yellowFrom: 1.3,
    redFrom: 0.7,
  };

  assert.equal(calculatePaceLevel(0.05, 0.2, strict), 'yellow');
  assert.equal(calculatePaceLevel(0.11, 0.2, strict), 'red');
  assert.equal(calculatePaceLevel(0.4, 0.2, reversed), null);
  assert.equal(calculatePaceLevel(0.4, 0, SPEED_BOUNDS), null); // limit switched off
});

test('writeHistory replaces the file and leaves no temporary copy', () => {
  const snapshots: Snapshot[] = [
    {
      t: T0,
      spent: 0.5,
      total: 9.5,
    },
  ];

  writeHistory(snapshots);

  assert.deepEqual(readHistory(), snapshots);
  assert.equal(existsSync(`${getHistoryPath()}.tmp`), false);
});

test('readHistory drops a record without a spend', () => {
  writeHistory([]);
  writeFileSync(
    getHistoryPath(),
    JSON.stringify([
      {
        t: T0,
        total: 5,
      },
      {
        t: T0,
        spent: -1,
        total: 5,
      },
      {
        t: T0,
        spent: 0.2,
        total: 4.8,
      },
    ]),
  );

  const kept = readHistory();

  assert.deepEqual(kept, [
    {
      t: T0,
      spent: 0.2,
      total: 4.8,
    },
  ]);
});

test('clearHistory drops the stored records', () => {
  writeHistory([
    {
      t: T0,
      spent: 0.1,
      total: 5,
    },
  ]);
  clearHistory();

  assert.deepEqual(readHistory(), []);
});
