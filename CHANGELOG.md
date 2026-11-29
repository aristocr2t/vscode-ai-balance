# Changelog

## 0.1.0

- Status bar items for the Kimi Code quota pools and for the DeepSeek balance.
- Pacing colours from the elapsed share of a window and from the hourly DeepSeek spend.
- Per-minute DeepSeek history in `~/.config/vscode-ai-balance/history.json`.
- Counters refetch on window focus after a minute of idle time.
- API keys stay in the VS Code secret storage, never in a file.
- Base URLs are application-scoped, so a workspace cannot send a stored key to another host.
- Polls never overlap, a failed poll still schedules the next one, and a stale warning colour clears.
- DeepSeek history is written atomically, survives damaged records, and is dropped when the key changes.
- A non-USD DeepSeek balance gets no speed and no traffic light, and a balance that is not a number is rejected.
