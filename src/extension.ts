import * as vscode from 'vscode';

import type { Rate } from './history';
import type { Balance, Bounds, KimiUsage, PaceLevel, Pool } from './usage';

import {
  WINDOW_5H_MS,
  WINDOW_MONTH_MS,
  calculateExpectation,
  calculatePace,
  formatDaysLeft,
  formatDeepseekLabel,
  formatKimiMonthLabel,
  formatKimiWindowLabel,
  formatRemaining,
  parseDeepseek,
  parseKimi,
} from './usage';
import { DEEPSEEK_SECRET, KIMI_SECRET } from './secrets';
import {
  calculatePaceLevel,
  calculateSpeedGap,
  clearHistory,
  getRate,
  pruneHistory,
  readHistory,
  recordSample,
  writeHistory,
} from './history';

// A window that regains focus after this much idle time refetches instead of showing stale counters.
const STALE_SYNC_MS = 60000;

const REQUEST_TIMEOUT_MS = 10000;

// setTimeout overflows past 2^31-1 ms and then fires at once, so the interval stays inside this bound.
const MAX_INTERVAL_MINUTES = 1440;

let kimiItem: vscode.StatusBarItem;
let windowItem: vscode.StatusBarItem;
let deepseekItem: vscode.StatusBarItem;
let secretStorage: vscode.SecretStorage;
let chain: Promise<void> = Promise.resolve();
let timer: NodeJS.Timeout | undefined;
let lastSyncAt = 0;
let disposed = false;

/** Pacing bounds of the Kimi pools, as shares of the elapsed window. */
function getPaceBounds(): Bounds {
  const config = vscode.workspace.getConfiguration('aiBalance');
  const bounds: Bounds = {
    yellowFrom: config.get<number>('kimiYellowFrom', 0.9),
    redFrom: config.get<number>('kimiRedFrom', 1.1),
  };

  return bounds;
}

/** Pacing bounds of the DeepSeek speed, as shares of the hourly limit. */
function getSpeedBounds(): Bounds {
  const config = vscode.workspace.getConfiguration('aiBalance');
  const bounds: Bounds = {
    yellowFrom: config.get<number>('deepseekYellowFrom', 0.7),
    redFrom: config.get<number>('deepseekRedFrom', 1.3),
  };

  return bounds;
}

/** Foreground colour carries the pacing: a normal pace stays neutral, only yellow and red stand out. */
function getLevelColor(level: PaceLevel | null): vscode.ThemeColor | undefined {
  if (level !== 'yellow' && level !== 'red') {
    return undefined;
  }

  const color = new vscode.ThemeColor(`charts.${level}`);

  return color;
}

/** Arrow-marked difference with one decimal: `↑18.0%`, `↓11.5%`. */
function formatSigned(difference: number, suffix: string): string {
  const arrow = difference >= 0 ? '↑' : '↓';
  const label = `${arrow}${Math.abs(difference).toFixed(1)}${suffix}`;

  return label;
}

/** Arrow-marked money difference with cents: `↑$0.04`, `↓$1.20`. */
function formatMoney(difference: number): string {
  const arrow = difference >= 0 ? '↑' : '↓';
  const label = `${arrow}$${Math.abs(difference).toFixed(2)}`;

  return label;
}

/** Expected and actual share of a pool window, appended to a Kimi tooltip. */
function appendExpectation(
  tooltip: vscode.MarkdownString,
  pool: Pool | null | undefined,
  windowMs: number,
): vscode.MarkdownString {
  const expectation = calculateExpectation(pool, windowMs);

  if (!expectation) {
    return tooltip;
  }

  tooltip.appendMarkdown(`Порог использования: **${expectation.expected.toFixed(1)}%**  \n`);
  tooltip.appendMarkdown(`Разница: **${formatSigned(expectation.difference, '%')}**  \n`);

  return tooltip;
}

/** Tooltip of the monthly Kimi element: both month pools, the days until the reset and the gap to the clock. */
function buildMonthlyTooltip(kimi: KimiUsage): vscode.MarkdownString {
  const tooltip = new vscode.MarkdownString();

  if (kimi.plan) {
    tooltip.appendMarkdown(`**${kimi.plan}**  \n`);
  }

  if (kimi.monthly) {
    tooltip.appendMarkdown(`Всего потрачено: **${kimi.monthly.percent.toFixed(2)}%**  \n`);
  }

  if (kimi.code) {
    tooltip.appendMarkdown(`Код: **${kimi.code.percent.toFixed(2)}%**  \n`);
  }

  const daysLeft = kimi.monthly?.reset ? formatDaysLeft(kimi.monthly.reset) : null;

  if (daysLeft) {
    tooltip.appendMarkdown(`Обнулится через **${daysLeft}**  \n`);
  }

  return appendExpectation(tooltip, kimi.monthly, WINDOW_MONTH_MS);
}

/** Tooltip of the 5h window element: its own pool only. */
function buildWindowTooltip(kimi: KimiUsage): vscode.MarkdownString {
  const tooltip = new vscode.MarkdownString();

  if (kimi.session) {
    tooltip.appendMarkdown(`Окно 5ч: **${kimi.session.percent.toFixed(2)}%**  \n`);
  }

  const left = kimi.session?.reset ? formatRemaining(kimi.session.reset) : null;

  if (left) {
    tooltip.appendMarkdown(`Обнуление через **${left}**  \n`);
  }

  return appendExpectation(tooltip, kimi.session, WINDOW_5H_MS);
}

function buildDeepseekTooltip(balance: Balance, rate: Rate | null, hourlyLimit: number): vscode.MarkdownString {
  const tooltip = new vscode.MarkdownString();

  tooltip.appendMarkdown(`**${formatDeepseekLabel(balance)}** · ${balance.currency}  \n`);

  if (!balance.available) {
    tooltip.appendMarkdown('Баланс исчерпан — запросы отклоняются  \n');
  }

  if (!rate) {
    tooltip.appendMarkdown('Скорость расхода: собираю данные, нужно 10 минут  \n');

    return tooltip;
  }

  tooltip.appendMarkdown(`Скорость расхода: **$${rate.perHour.toFixed(2)}/час**  \n`);
  tooltip.appendMarkdown(`Израсходовано $${rate.spent.toFixed(2)} за ${rate.minutes.toFixed(0)} мин  \n`);
  tooltip.appendMarkdown(`Порог использования: **$${hourlyLimit.toFixed(2)}/час**  \n`);

  const gap = calculateSpeedGap(rate.perHour, hourlyLimit);

  if (gap) {
    tooltip.appendMarkdown(`Разница: **${formatSigned(gap.percent, '%')}** (${formatMoney(gap.above)}/час)  \n`);
  }

  return tooltip;
}

async function getJson(url: string, token: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const hint = response.status === 401 || response.status === 403 ? ' — проверьте ключ' : '';

    throw new Error(`HTTP ${response.status}${hint}`);
  }

  const body: unknown = await response.json();

  return body;
}

async function loadKimi(baseUrl: string, key: string | undefined): Promise<void> {
  if (!key) {
    kimiItem.text = 'Kimi —';
    kimiItem.color = undefined;
    kimiItem.tooltip = 'Ключ Kimi Code не задан — нажмите, чтобы ввести';
    kimiItem.command = 'aiBalance.setKimiKey';
    kimiItem.backgroundColor = undefined;
    windowItem.text = '';
    windowItem.color = undefined;
    windowItem.backgroundColor = undefined;
    windowItem.tooltip = undefined;

    return;
  }

  // Click refreshes the counters; details live in the hover tooltip.
  kimiItem.command = 'aiBalance.refresh';
  windowItem.command = 'aiBalance.refresh';

  try {
    const body = await getJson(`${baseUrl.replace(/\/$/, '')}/usages`, key);
    const kimi = parseKimi(body);

    if (!kimi) {
      throw new Error('в ответе нет квот limit_5h/limit_month_total');
    }

    kimiItem.text = formatKimiMonthLabel(kimi);
    kimiItem.color = getLevelColor(calculatePace(kimi.monthly, WINDOW_MONTH_MS, getPaceBounds()));
    kimiItem.backgroundColor = undefined;
    kimiItem.tooltip = buildMonthlyTooltip(kimi);
    windowItem.text = formatKimiWindowLabel(kimi);
    windowItem.color = getLevelColor(calculatePace(kimi.session, WINDOW_5H_MS, getPaceBounds()));
    windowItem.backgroundColor = undefined;
    windowItem.tooltip = buildWindowTooltip(kimi);
  } catch (err: any) {
    kimiItem.text = 'Kimi ⚠';
    kimiItem.color = new vscode.ThemeColor('statusBarItem.warningForeground');
    kimiItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    kimiItem.tooltip = `Kimi: ${err.message}`;
    windowItem.text = '';
    windowItem.color = undefined;
    windowItem.backgroundColor = undefined;
    windowItem.tooltip = undefined;
  }
}

async function loadDeepseek(baseUrl: string, key: string | undefined): Promise<void> {
  if (!key) {
    deepseekItem.text = 'DS —';
    deepseekItem.color = undefined;
    deepseekItem.tooltip = 'Ключ DeepSeek не задан — нажмите, чтобы ввести';
    deepseekItem.command = 'aiBalance.setDeepseekKey';
    deepseekItem.backgroundColor = undefined;

    return;
  }

  deepseekItem.command = 'aiBalance.refresh';

  try {
    const body = await getJson(`${baseUrl.replace(/\/$/, '')}/user/balance`, key);
    const balance = parseDeepseek(body);

    if (!balance) {
      throw new Error('в ответе нет balance_infos');
    }

    const config = vscode.workspace.getConfiguration('aiBalance');
    const hourlyLimit = config.get<number>('deepseekHourlyLimit', 0.2);

    // Speed is measured in dollars, so another currency keeps no history and gets no light.
    const measured = balance.currency === 'USD';
    const now = Date.now();
    const snapshots = measured ? pruneHistory(readHistory(), now) : [];

    if (measured && recordSample(snapshots, balance.total, now)) {
      writeHistory(snapshots);
    }

    const rate = measured ? getRate(snapshots) : null;
    const level = rate ? calculatePaceLevel(rate.perHour, hourlyLimit, getSpeedBounds()) : null;

    deepseekItem.text = formatDeepseekLabel(balance);
    deepseekItem.color = getLevelColor(level);
    // No money at all is the only state that still paints the background.
    deepseekItem.backgroundColor = balance.available ? undefined : new vscode.ThemeColor('statusBarItem.errorBackground');
    deepseekItem.tooltip = buildDeepseekTooltip(balance, rate, hourlyLimit);
  } catch (err: any) {
    deepseekItem.text = 'DS ⚠';
    deepseekItem.color = new vscode.ThemeColor('statusBarItem.warningForeground');
    deepseekItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    deepseekItem.tooltip = `DeepSeek: ${err.message}`;
  }
}

function getIntervalMs(): number {
  const configured = vscode.workspace.getConfiguration('aiBalance').get<number>('refreshMinutes', 1);
  const minutes = Math.min(MAX_INTERVAL_MINUTES, Math.max(1, configured));
  const intervalMs = minutes * 60000;

  return intervalMs;
}

function scheduleRefresh(delay: number): void {
  clearTimeout(timer);
  timer = undefined;

  if (disposed) {
    return;
  }

  timer = setTimeout(() => refresh(false), delay);
}

/**
 * One poll at a time: two overlapping polls could apply an older balance over a newer one and count
 * the same spend twice. A failed poll still schedules the next one, so a broken keychain heals itself.
 */
function refresh(force: boolean): Promise<void> {
  // Unfocused window: no network, no timer; the focus handler restarts the loop.
  if (!force && !vscode.window.state.focused) {
    return Promise.resolve();
  }

  chain = chain
    .then(() => syncOnce())
    .catch((err: any) => {
      console.error('[ai-balance] refresh failed', err);
    })
    .finally(() => scheduleRefresh(getIntervalMs()));

  return chain;
}

async function syncOnce(): Promise<void> {
  const config = vscode.workspace.getConfiguration('aiBalance');
  const kimiKey = await secretStorage.get(KIMI_SECRET);
  const deepseekKey = await secretStorage.get(DEEPSEEK_SECRET);

  // Independent failures: a broken key must not hide the other provider.
  await Promise.all([
    loadKimi(config.get<string>('kimiBaseUrl', ''), kimiKey),
    loadDeepseek(config.get<string>('deepseekBaseUrl', ''), deepseekKey),
  ]);

  lastSyncAt = Date.now();
}

/**
 * Focus arrives after switching windows or waking the machine, and both can leave the counters hours old.
 * Only a gap of `STALE_SYNC_MS` refetches: a shorter one just restarts the timer.
 */
function syncIfStale(): void {
  if (Date.now() - lastSyncAt >= STALE_SYNC_MS) {
    void refresh(true);

    return;
  }

  if (!timer) {
    scheduleRefresh(getIntervalMs());
  }
}

async function setKey(context: vscode.ExtensionContext, secretName: string, prompt: string): Promise<void> {
  const value = await vscode.window.showInputBox({
    prompt,
    password: true,
    ignoreFocusOut: true,
  });

  if (value === undefined) {
    return;
  }

  const trimmed = value.trim();

  if (trimmed) {
    await context.secrets.store(secretName, trimmed);
  } else {
    await context.secrets.delete(secretName);
  }

  // Another account brings another balance, which the stored history would read as spend.
  if (secretName === DEEPSEEK_SECRET) {
    clearHistory();
  }

  await refresh(true);
}

export function activate(context: vscode.ExtensionContext): void {
  secretStorage = context.secrets;

  // Left side, higher priority sits further left. Git Graph uses 1, so -1/-2/-3 put all three right of it.
  kimiItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, -1);
  windowItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, -2);
  deepseekItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, -3);

  kimiItem.show();
  windowItem.show();
  deepseekItem.show();

  context.subscriptions.push(
    kimiItem,
    windowItem,
    deepseekItem,
    vscode.commands.registerCommand(
      'aiBalance.setKimiKey',
      () => setKey(context, KIMI_SECRET, 'Kimi Code API key (kimi.ai/code/console)'),
    ),
    vscode.commands.registerCommand(
      'aiBalance.setDeepseekKey',
      () => setKey(context, DEEPSEEK_SECRET, 'DeepSeek API key (platform.deepseek.com)'),
    ),
    vscode.commands.registerCommand('aiBalance.refresh', () => refresh(true)),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('aiBalance')) {
        void refresh(false);
      }
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        syncIfStale();
      }
    }),
    {
      dispose: () => {
        disposed = true;

        clearTimeout(timer);
      },
    },
  );

  void refresh(false);
}

export function deactivate(): void {
  disposed = true;

  clearTimeout(timer);
}
