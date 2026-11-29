// Pure parsing and formatting for the two providers; no VS Code imports so the compiled output runs under node --test.

// shortcut: the 5h window comes from limits[0].window.duration and the month is taken as 30 days,
// parse both if Kimi changes its windows.
export const WINDOW_5H_MS = 300 * 60000;
export const WINDOW_MONTH_MS = 30 * 24 * 60 * 60000;

/** Used share of one quota pool and the moment it resets. */
export interface Pool {
  percent: number;
  reset: string | null;
}

/** Quota pools of a Kimi Code account. */
export interface KimiUsage {
  session: Pool | null;
  monthly: Pool | null;
  code: Pool | null;
  plan: string | null;
}

/** DeepSeek balance in the account currency. */
export interface Balance {
  currency: string;
  total: number;
  available: boolean;
}

/** Yellow and red bounds as shares of a threshold: an elapsed window or an hourly limit. */
export interface Bounds {
  yellowFrom: number;
  redFrom: number;
}

export type PaceLevel = 'green' | 'yellow' | 'red';

/** Share a window expects by now and the gap between the used share and that share. */
export interface Expectation {
  expected: number;
  difference: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Reads one ratio pool: the used share in percent and the reset moment. */
export function parsePool(pool: unknown): Pool | null {
  if (!isRecord(pool)) {
    return null;
  }

  const ratio = pool.used_ratio;

  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0) {
    return null;
  }

  const percent = Math.min(1, ratio) * 100;
  const reset = typeof pool.reset_time === 'string' ? pool.reset_time : null;

  return {
    percent,
    reset,
  };
}

/** Reads the Kimi usage payload; `null` when neither the 5h nor the month pool is usable. */
export function parseKimi(body: unknown): KimiUsage | null {
  // shortcut: only ratio pools are read, a count-based usages array yields null; add a branch if Kimi stops sending ratios
  if (!isRecord(body) || !isRecord(body.usages)) {
    return null;
  }

  const usages = body.usages;
  const session = parsePool(usages.limit_5h);
  const monthly = parsePool(usages.limit_month_total);
  const code = parsePool(usages.limit_month_code);

  if (!session && !monthly) {
    return null;
  }

  const plan = parsePlan(body);

  return {
    session,
    monthly,
    code,
    plan,
  };
}

/** Membership level, `null` when Kimi reports the unspecified default. */
function parsePlan(body: Record<string, unknown>): string | null {
  const user = body.user;

  if (!isRecord(user) || !isRecord(user.membership)) {
    return null;
  }

  const level = user.membership.level;
  const plan = typeof level === 'string' && level !== 'LEVEL_UNSPECIFIED' ? level : null;

  return plan;
}

/** Reads the DeepSeek balance payload, preferring the USD account. */
export function parseDeepseek(body: unknown): Balance | null {
  if (!isRecord(body) || !Array.isArray(body.balance_infos) || body.balance_infos.length === 0) {
    return null;
  }

  const info = findUsdInfo(body.balance_infos) ?? body.balance_infos[0];

  if (!isRecord(info)) {
    return null;
  }

  const total = parseTotal(info.total_balance);

  if (total === null) {
    return null;
  }

  return {
    currency: typeof info.currency === 'string' ? info.currency : '',
    total,
    available: body.is_available !== false,
  };
}

/** Balance as a number: a finite number or a non-empty numeric string, anything else is unusable. */
function parseTotal(value: unknown): number | null {
  if (typeof value === 'number') {
    const finite = Number.isFinite(value) ? value : null;

    return finite;
  }

  if (typeof value !== 'string' || value.trim() === '') {
    return null;
  }

  const parsed = Number(value);
  const total = Number.isFinite(parsed) ? parsed : null;

  return total;
}

function findUsdInfo(infos: unknown[]): unknown {
  const usd = infos.find((info) => isRecord(info) && info.currency === 'USD');

  return usd;
}

export function formatPercent(value: number): string {
  const percent = `${value < 10 ? value.toFixed(1) : Math.round(value)}%`;

  return percent;
}

/** Time left until a pool resets, always in whole minutes; `null` when the reset moment is unknown. */
export function formatRemaining(reset: string | null | undefined, now = Date.now()): string | null {
  const leftMs = reset ? Date.parse(reset) - now : Number.NaN;

  if (!Number.isFinite(leftMs)) {
    return null;
  }

  if (leftMs <= 0) {
    return '0m';
  }

  const minutes = Math.floor(leftMs / 60000);

  return `${minutes}m`;
}

/** Whole days until a pool resets, so a tooltip says "12 дн" instead of a date. */
export function formatDaysLeft(reset: string | null | undefined, now = Date.now()): string | null {
  const leftMs = reset ? Date.parse(reset) - now : Number.NaN;

  if (!Number.isFinite(leftMs)) {
    return null;
  }

  const days = Math.max(0, Math.round(leftMs / 86400000));

  return `${days} дн`;
}

/** Share of the window already elapsed and the gap between the used share and that share. */
export function calculateExpectation(
  pool: Pool | null | undefined,
  windowMs: number,
  now = Date.now(),
): Expectation | null {
  const leftMs = pool?.reset ? Date.parse(pool.reset) - now : Number.NaN;

  if (!Number.isFinite(leftMs)) {
    return null;
  }

  const elapsed = Math.min(1, Math.max(0, 1 - leftMs / windowMs));
  const expected = elapsed * 100;
  const difference = (pool?.percent ?? 0) - expected;

  return {
    expected,
    difference,
  };
}

/**
 * Used share of a pool against the share of its window that already passed.
 * Below `yellowFrom` of the clock the pace is normal, `yellowFrom..redFrom` is yellow, past `redFrom` is red.
 */
export function calculatePace(
  pool: Pool | null | undefined,
  windowMs: number,
  bounds: Bounds | null | undefined,
  now = Date.now(),
): PaceLevel | null {
  const leftMs = pool?.reset ? Date.parse(pool.reset) - now : Number.NaN;

  if (!Number.isFinite(leftMs)) {
    return null;
  }

  if (!Number.isFinite(bounds?.yellowFrom) || !Number.isFinite(bounds?.redFrom) || (bounds?.redFrom ?? 0) <= (bounds?.yellowFrom ?? 0)) {
    return null;
  }

  const elapsed = Math.min(1, Math.max(0, 1 - leftMs / windowMs));
  const used = (pool?.percent ?? 0) / 100;

  if (elapsed <= 0) {
    return used > 0 ? 'red' : 'green';
  }

  // Micro-share rounding keeps exact bound hits (0.9, 1.1) inside the yellow band.
  const ratio = Math.round((used / elapsed) * 1e6);

  if (ratio > Math.round((bounds?.redFrom ?? 0) * 1e6)) {
    return 'red';
  }

  if (ratio >= Math.round((bounds?.yellowFrom ?? 0) * 1e6)) {
    return 'yellow';
  }

  return 'green';
}

export function formatKimiMonthLabel(kimi: KimiUsage): string {
  if (!kimi.monthly) {
    return 'Kimi';
  }

  const label = `Kimi ${formatPercent(kimi.monthly.percent)}`;

  return label;
}

/** Time left in the 5h window and the used share of that window. */
export function formatKimiWindowLabel(kimi: KimiUsage, now = Date.now()): string {
  const parts: string[] = [];

  if (kimi.session?.reset) {
    const left = formatRemaining(kimi.session.reset, now);

    if (left) {
      parts.push(left);
    }
  }

  if (kimi.session) {
    parts.push(formatPercent(kimi.session.percent));
  }

  const label = parts.join(' ');

  return label;
}

export function formatDeepseekLabel(balance: Balance): string {
  const symbol = balance.currency === 'USD' ? '$' : balance.currency === 'CNY' ? '¥' : `${balance.currency} `;
  const label = `DS ${symbol}${balance.total.toFixed(2)}`;

  return label;
}
