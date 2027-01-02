# Usage and limits

Open **Usage** (`mod+u`) and enable **Show in Usage** (or **Usage access**) for each provider you want scanned under **Settings → Providers**. This allows reading local history and, for some providers, sign-in data. Costs estimate API prices and can differ from your bill. `/wrapped` shows your year.

Scanned history defaults to 92 days. Change `usageHistoryRetentionDays` in `userdata/settings.json` (e.g. `365` or `"unlimited"`). Views cover up to 90 days.

## Wrapped 2026

Open **Usage → Wrapped 2026** or enter `/wrapped` in the composer. Connect each environment you want to include. Wrapped needs at least 20 prompts from January 1 through December 21, 2026, in UTC. The client combines activity from connected environments and counts a copied thread only once. Rankings use an upstream sample from November 22 through December 21; CoCode does not send your history anywhere.

## Understand your usage

Usage aggregates history across Codex, Claude Code, Cursor, Grok Build, OpenCode, Antigravity, GitHub Copilot, Pi, and Muse Code from your selected environments. Estimates reflect API-equivalent rates (not your subscription bill); **Premium** shows Fast/Ultrafast surcharge, and **Other** shows unsplit provider-reported costs.

- **Usage access**: CoCode reads an agent's local history only for agents you have turned on and allowed. Cursor, Grok Build, OpenCode Go, and Antigravity limits, Claude reset credits, and matching Claude limits to your account read the agent's sign-in and also require this permission.
- **Custom data directories**: Honors `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `COPILOT_HOME`, `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`, `OPENCODE_DATA_DIR`, `ANTIGRAVITY_DATA_DIR`, and `XDG_DATA_HOME` (Muse). Use absolute or `~/` paths. Set `COCODE_HOST_ID` to pin a container's host identity.
- **Older Antigravity history**: Usage reads conversations from a separate legacy installation when the corresponding instance is enabled and has usage access.
- **Exclusions**: Codex and Claude Code 2.0.63+ text-generation runs (titles, commits, PR text, review guides) and Grok turns without a saved completed-turn record are not included.

## Custom model prices and filtering

- **Custom prices & model mapping**: Open the environment dropdown on **Usage → Model prices** (or click **Set price** on an unpriced model) to set USD per million input/output/cache tokens, or set **Map to** to merge a preview/alias model ID into a target model's totals.
- **Filter models**: Add `usageModelFilter` to `<cocode-home>/userdata/settings.json` (applied before **Map to**):

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

## Subscription limits

**Usage → Limits** pools subscription quotas per provider across connected environments and hubs (deduplicating the same account signed in on multiple machines).

By default, bars show remaining allowance. To track consumption instead, enable **Show usage consumed** in **Settings → General** (web/desktop) or **Settings → Appearance** (iOS; the iOS **Subscription usage** widget follows this choice).

- Use `/usage-limits` in the composer for the current model, or enable **Settings → Appearance → Thread details → Usage limits** on web and desktop.
- Pure API keys rarely report quotas. **Cursor** reports monthly Auto + API quotas via `CURSOR_AUTH_TOKEN`, default sign-in, or `CURSOR_API_KEY`; **Grok Build** reports billing-period quotas for `grok login` (not `XAI_API_KEY`); **OpenCode** reports Go allowances and Console budgets; **Muse Code** reports session/weekly limits after a turn.
- **Antigravity** (1.5.22+ with Google sign-in) can count the same Google account once per environment. It hides Claude and GPT limits until you use some of them; turn on **Other models** in the **…** menu next to Antigravity to always show them.
- **Use reset** spends banked Codex or Claude reset credits where supported (Claude resets are unavailable on macOS Keychain logins).

## Connect a CLIProxyAPI hub

Open **Settings → Providers → Usage sources → Add source → CLIProxyAPI hub** (**Add usage source** on mobile), choose the environment, and enter the hub URL and management key. Pools Codex, Claude, and Grok accounts under **Usage → Limits** (including Codex **Use reset**). Configure the provider's endpoint to the same URL if you want threads to display that hub's limits.

If Claude threads run through the hub, also [set it up to keep Claude's prompt cache](./providers-claude.md#openrouter-and-local-routers).

## Connect an HTTP quota source

Open **Settings → Providers → Usage sources → Add source → HTTP quota source** (**Add usage source** on mobile) with a GET endpoint (and optional bearer token) returning:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "primary",
      "label": "My coding plan",
      "providerInstanceId": "work-codex",
      "windows": [
        {
          "id": "monthly",
          "kind": "monthly",
          "label": "Monthly budget",
          "usedPercent": 35,
          "resetsAt": "2026-12-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

`kind` is `session`, `weekly`, `monthly`, or `other`. Setting `providerInstanceId` binds the quota windows to that instance's thread details card.
