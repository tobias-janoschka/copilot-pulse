# Copilot Pulse

**Where did those 4.7 million tokens go?**

Copilot Pulse turns your local GitHub Copilot CLI history into an interactive dashboard. Follow a spike in usage from a two-week trend down to the model calls and tool runs in a single chat.

**No uploads. No API key. No server.** The report opens in your browser and works offline.

[Quick start](#quick-start) · [Explore a spike](#explore-a-spike) · [Privacy](#what-stays-private)

![Copilot Pulse overview showing 4.7 million tokens across 87 sessions, a 14-day AI credits trend and a breakdown of activity by feature](./docs/overview.png)

*Fictional CLI activity. Want to click around first? Open [src/index.html](./src/index.html) locally for a separate demo with sample data. All you need is a browser with JavaScript enabled.*

## Quick start

Clone or download this repository on the machine where you use Copilot CLI. Pick **one** runtime you already have. There are no npm or pip packages to install.

| Runtime | Windows · double-click | macOS / Linux · run from the repository root |
|---|---|---|
| Node.js 18+ | [open-dashboard-node.cmd](./open-dashboard-node.cmd) | `node ./src/node/collect.js` |
| Python 3.10+ | [open-dashboard-python.cmd](./open-dashboard-python.cmd) | `python3 ./src/python/collect.py` |
| PowerShell 7.4+ or Windows PowerShell 5.1 | [open-dashboard-ps.cmd](./open-dashboard-ps.cmd) | `pwsh -NoProfile -File ./src/powershell/collect.ps1` |

On Windows, the launcher opens the report for you. On macOS or Linux, open `src/my-usage.html` in your browser after the command finishes. Keep it alongside the JavaScript and CSS files in `src`.

**To refresh, rerun the same launcher or command.** The report is a snapshot. Reloading the browser alone won't pick up new chats.

> [!TIP]
> Lots of history? Node.js and Python are faster than PowerShell on large collections. If your organization restricts PowerShell scripts, use an approved runner instead.

## Explore a spike

In the example above, token usage rose **87%**. Here's how to investigate a jump like that in your own report:

1. **Find the busy days.** In **Overview**, switch **Usage trend** from **Events** to **Input + output tokens**. Compare the solid line with the previous period, then filter by repository to narrow it down.
2. **Compare models.** In **Model token share**, switch from **Tokens** to **Credits**. The model that processed the most tokens might not be the one that used the most AI credits.
3. **Open a chat.** In **Chat sessions**, expand a project and select a chat. Its timeline shows individual model calls, token counts and tool outcomes. Use **Feature insights** to find other chats that used the same agent, skill or tool.

One reason totals can look surprisingly high: **reused context counts each time a model processes it**. Cached reads are already part of input tokens. Don't add them twice.

AI credits come from recorded CLI charges. A dash means *not reported*, and *partial* means only a subtotal is available. For account-wide usage and invoices, check [GitHub billing](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing).

## What stays private

Pulse reads your CLI logs without changing them. It leaves prompts, responses, commands, tool arguments and full working-directory paths out of the report.

**Keep your report private.** Git ignores `src/my-usage.html`, but it can contain chat titles, repository names and folder names. Check those before sharing a screenshot.

Missing a chat? Pulse reads retained CLI history under `~/.copilot` or `COPILOT_HOME`. Sessions started in VS Code count only if they write CLI logs. For older chats, select the recorded month.
