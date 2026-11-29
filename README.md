# AI Balance

Two status bar items for VS Code: the Kimi Code subscription quota and the DeepSeek balance.

- `Kimi 17%` — the monthly total pool; the text colour follows the pace of the month (a 30-day window counted back from `reset_time`).
- `80m 6.5%` — minutes left before the 5h window resets and the used share of that window; the text colour follows the pace of the window.
- Both items share one traffic-light scheme: the default text colour means spending is below `aiBalance.kimiYellowFrom` (0.9) of the share of the window that already passed, yellow covers 0.9 to `aiBalance.kimiRedFrom` (1.1), red is above 1.1. The bounds are configurable. Beyond those bounds nothing paints a background; a request error keeps the warning background.
- Each item carries its own tooltip. `Kimi 17%` shows the subscription level, `Spent in total`, `Code`, `Resets in N d`, `Usage threshold` (the share the clock expects by now) and `Difference` in percent against that expectation. `80m 6.5%` shows the used share, `Resets in Nm`, `Usage threshold` and `Difference`. A click opens nothing: the data lives in the hover tooltip.
- `DS $12.34` — `total_balance` from the DeepSeek response, coloured by the spend of the stored window.
  - `~/.config/vscode-ai-balance/history.json` holds one record per minute: `{"t": <minute start>, "spent": <spend of the minute>, "total": <last balance>, "topUp": true}`. The record of the current minute is extended on every poll (the spend accumulates and `total` moves), while a top-up lifts `total`, sets `topUp` and never reduces the spend of the minute. The last 60 minutes are kept and older records are dropped, so the speed window and the hourly threshold agree.
  - Speed is the summed `spent` of the stored window divided by the hours it covers (`$/hour`). Until 10 minutes of records exist there is no speed and the text stays neutral. Traffic light: yellow from `aiBalance.deepseekYellowFrom` (0.7) to `aiBalance.deepseekRedFrom` (1.3) of `aiBalance.deepseekHourlyLimit` (`$0.20/hour` by default), red above 1.3, otherwise the text stays neutral. `0` switches the light off.
  - A balance in another currency keeps no history and gets no speed or light, because the hourly limit is in dollars. Changing or clearing the DeepSeek key drops the history, so a new account does not read as spend.
  - The background turns red only on `is_available: false`, when no money is left; balance thresholds no longer paint anything. The tooltip shows the balance and its currency, the speed in `$/hour`, the spend of the window, the `Usage threshold` (the hourly limit) and the `Difference` in percent and dollars.
- A missing key shows `Kimi —` or `DS —`, and a click opens the input box. Keys are stored in the VS Code secret storage under `aiBalance.kimiKey` and `aiBalance.deepseekKey`, which the platform keeps in the OS credential store (Keychain on macOS); no plaintext key file is written. Because secrets belong to the extension id, changing `publisher` or `name` asks for the keys again.
- `~/.config/vscode-ai-balance/history.json` (mode `0600`) holds the DeepSeek samples, which are not secrets.
- An unfocused window sends no requests. On focus the counters refetch when more than a minute passed since the last successful poll, which covers switching between windows and waking the machine after a closed lid; fresher data only restarts the timer.

## Install

```bash
ln -sfn "$PWD" ~/.vscode/extensions/aristocr2t.ai-balance-0.1.0
```

Then run `Developer: Reload Window` and pick a command:

- `AI Balance: Set Kimi Code API Key` — a key from https://kimi.ai/code/console (for China set `aiBalance.kimiBaseUrl = https://api.kimi.com/coding/v1`);
- `AI Balance: Set DeepSeek API Key` — a key from https://platform.deepseek.com/api_keys.

A click on any item refetches the counters (the `AI Balance: Refresh` command); a click on an item without a key opens its input box.

`aiBalance.kimiBaseUrl` and `aiBalance.deepseekBaseUrl` are application-scoped, so a workspace cannot redirect a request that carries your key.

Settings: `aiBalance.kimiBaseUrl`, `aiBalance.kimiYellowFrom` (0.9), `aiBalance.kimiRedFrom` (1.1), `aiBalance.deepseekBaseUrl`, `aiBalance.deepseekHourlyLimit` (0.20), `aiBalance.deepseekYellowFrom` (0.7), `aiBalance.deepseekRedFrom` (1.3), `aiBalance.refreshMinutes` (1 by default).

## Limits

- `GET {kimiBaseUrl}/usages` is the internal API of the Kimi Code client and has no public documentation, so its schema can change. Polling more often than once a minute is not advised because of anti-fraud checks.
- Kimi quotas belong to a Kimi Code key, not to the `platform.kimi.ai` API platform, which exposes only the balance at `/v1/users/me/balance`.
- DeepSeek has no subscription quotas, only a balance, and its concurrency limits are never published: it answers HTTP 429.
- Pausing relies on window focus (`window.state.focused`). An idle window needs no setting, yet an active window with nobody at it keeps polling. `aiBalance.refreshMinutes` accepts 1 to 1440, because a longer delay overflows the timer.
- A poll never overlaps another one: a double click or a burst of focus events queues a single extra poll instead of racing two answers for the same item.
- A tooltip cannot be opened by a click: a status bar item only has a hover tooltip, and the API cannot show it programmatically. A click stays a refresh.

## Development

The code is TypeScript in `src/` and builds into `out/`, with `out/extension.js` as the entry point.

```bash
npm install
npm run compile   # tsc -p .
npm run watch     # rebuild on change
npm test          # compile + node --test out
```

Run `Developer: Reload Window` after a build so the window picks up the new `out/`.

## Checks

```bash
npm test
```
