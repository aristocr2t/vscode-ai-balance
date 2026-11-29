import * as assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Bounds } from './usage';

import {
  WINDOW_5H_MS,
  WINDOW_MONTH_MS,
  calculateExpectation,
  calculatePace,
  formatDeepseekLabel,
  formatKimiMonthLabel,
  formatKimiWindowLabel,
  formatRemaining,
  parseDeepseek,
  parseKimi,
} from './usage';

const PACE_BOUNDS: Bounds = {
  yellowFrom: 0.9,
  redFrom: 1.1,
};

test('parseKimi reads ratio pools and plan', () => {
  const kimi = parseKimi({
    usages: {
      limit_5h: {
        used_ratio: 0.0646,
        reset_time: '2026-11-12T13:20:00Z',
      },
      limit_month_total: {
        used_ratio: 0.1652,
        reset_time: '2026-12-10T16:20:00Z',
      },
      limit_month_code: {
        used_ratio: 0.09,
      },
    },
    user: {
      membership: {
        level: 'LEVEL_ADVANCED',
      },
    },
  });

  assert.ok(kimi);
  assert.ok(kimi.session);
  assert.ok(kimi.monthly);
  assert.ok(kimi.code);
  assert.equal(kimi.session.percent.toFixed(4), '6.4600');
  assert.equal(kimi.monthly.percent.toFixed(4), '16.5200');
  assert.equal(kimi.code.percent, 9);
  assert.equal(kimi.plan, 'LEVEL_ADVANCED');

  const now = Date.parse('2026-11-12T12:20:00Z');

  assert.equal(formatKimiMonthLabel(kimi), 'Kimi 17%');
  assert.equal(formatKimiWindowLabel(kimi, now), '60m 6.5%');
  assert.equal(calculatePace(kimi.session, WINDOW_5H_MS, PACE_BOUNDS, now), 'green');
});

test('parseKimi clamps above 100% and drops unknown ratio', () => {
  const kimi = parseKimi({
    usages: {
      limit_5h: {
        used_ratio: 1.4,
      },
      limit_month_total: {
        used_ratio: -1,
      },
    },
  });

  assert.ok(kimi);
  assert.ok(kimi.session);
  assert.equal(kimi.session.percent, 100);
  assert.equal(kimi.monthly, null);

  // No reset time in the payload means no countdown and no pacing colour.
  assert.equal(formatKimiWindowLabel(kimi), '100%');
  assert.equal(calculatePace(kimi.session, WINDOW_5H_MS, PACE_BOUNDS), null);
});

test('formatRemaining counts whole minutes and passed resets', () => {
  const now = Date.parse('2026-11-12T12:00:00Z');

  assert.equal(formatRemaining('2026-11-12T14:30:30Z', now), '150m');
  assert.equal(formatRemaining('2026-11-12T12:40:00Z', now), '40m');
  assert.equal(formatRemaining('2026-11-12T11:59:00Z', now), '0m');
  assert.equal(formatRemaining(undefined, now), null);
});

test('calculatePace compares used share with the elapsed share of the 5h window', () => {
  // 73m left of a 300m window leaves 75.67% elapsed: under 68.1% is green, 68.1-83.2% yellow, above red.
  const reset = '2026-11-12T13:13:00Z';
  const now = Date.parse('2026-11-12T12:00:00Z');
  const at = (used: number) => calculatePace({ percent: used, reset }, WINDOW_5H_MS, PACE_BOUNDS, now);

  assert.equal(at(42), 'green');
  assert.equal(at(68), 'green'); // just under the 90% mark of 75.67% elapsed
  assert.equal(at(69), 'yellow');
  assert.equal(at(83), 'yellow'); // still inside 110% of the elapsed share
  assert.equal(at(84), 'red');
  assert.equal(at(0), 'green');
});

test('month pool paces against a 30 day window', () => {
  // Reset in 15 days leaves 15 of the 30 days elapsed: half the month is gone.
  const now = Date.parse('2026-11-26T00:00:00Z');
  const month = (used: number) =>
    calculatePace({ percent: used, reset: '2026-12-11T00:00:00Z' }, WINDOW_MONTH_MS, PACE_BOUNDS, now);

  assert.equal(month(40), 'green');
  assert.equal(month(46), 'yellow');
  assert.equal(month(60), 'red');
});

test('calculateExpectation reports the clock share and the gap to it', () => {
  // 73m left of a 300m window means the clock expects 75.67% by now.
  const now = Date.parse('2026-11-12T12:00:00Z');
  const expectation = calculateExpectation({ percent: 42, reset: '2026-11-12T13:13:00Z' }, WINDOW_5H_MS, now);

  assert.ok(expectation);
  assert.equal(expectation.expected.toFixed(2), '75.67');
  assert.equal(expectation.difference.toFixed(2), '-33.67');
  assert.equal(calculateExpectation({ percent: 42, reset: null }, WINDOW_5H_MS, now), null);
});

test('calculatePace honours custom bounds and rejects unusable ones', () => {
  const reset = '2026-11-12T13:13:00Z'; // 75.67% of the window elapsed
  const now = Date.parse('2026-11-12T12:00:00Z');
  const tight: Bounds = {
    yellowFrom: 0.5,
    redFrom: 0.6,
  };
  const reversed: Bounds = {
    yellowFrom: 1.1,
    redFrom: 0.9,
  };

  assert.equal(calculatePace({ percent: 42, reset }, WINDOW_5H_MS, tight, now), 'yellow');
  assert.equal(calculatePace({ percent: 50, reset }, WINDOW_5H_MS, tight, now), 'red');
  assert.equal(calculatePace({ percent: 42, reset }, WINDOW_5H_MS, reversed, now), null);
  assert.equal(calculatePace({ percent: 42, reset }, WINDOW_5H_MS, undefined, now), null);
});

test('parseKimi rejects a payload without ratio pools', () => {
  assert.equal(
    parseKimi({
      usages: [
        {
          scope: 'all',
          detail: {
            limit: '100',
          },
        },
      ],
    }),
    null,
  );
  assert.equal(parseKimi({}), null);
  assert.equal(parseKimi(null), null);
});

test('parseDeepseek prefers USD and keeps availability', () => {
  const balance = parseDeepseek({
    is_available: true,
    balance_infos: [
      {
        currency: 'CNY',
        total_balance: '110.00',
      },
      {
        currency: 'USD',
        total_balance: '12.345',
      },
    ],
  });
  const empty = parseDeepseek({
    is_available: false,
    balance_infos: [
      {
        currency: 'CNY',
        total_balance: '0',
      },
    ],
  });

  assert.ok(balance);
  assert.ok(empty);
  assert.equal(balance.currency, 'USD');
  assert.equal(formatDeepseekLabel(balance), 'DS $12.35');
  assert.equal(empty.available, false);
  assert.equal(parseDeepseek({ balance_infos: [] }), null);
});

test('parseDeepseek rejects a balance that is not a number', () => {
  const withTotal = (total: unknown) => ({
    balance_infos: [
      {
        currency: 'USD',
        total_balance: total,
      },
    ],
  });

  assert.equal(parseDeepseek(withTotal(null)), null);
  assert.equal(parseDeepseek(withTotal('')), null);
  assert.equal(parseDeepseek(withTotal('  ')), null);
  assert.equal(parseDeepseek(withTotal(true)), null);
  assert.equal(parseDeepseek(withTotal('n/a')), null);
  assert.equal(parseDeepseek(withTotal('0.5'))?.total, 0.5);
});

test('parseDeepseek keeps a non-USD currency as it comes', () => {
  const balance = parseDeepseek({
    is_available: true,
    balance_infos: [
      {
        currency: 'CNY',
        total_balance: '110.00',
      },
    ],
  });

  assert.ok(balance);
  assert.equal(balance.currency, 'CNY');
  assert.equal(formatDeepseekLabel(balance), 'DS ¥110.00');
});
