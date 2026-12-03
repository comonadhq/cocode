# 0036. Project-linked browser profiles use ServerSettings overrides and reported profile catalogs

Date: 2026-12-02

Status: Accepted

## Context

CoCode users maintain named browser profiles (`Default`, custom persistent profiles, and `Incognito`) in device-local `ClientSettings`. Desktop syncs its profile list to every operable server in `reported-profiles.json`. Without a project link, every new browser tab across desktop, remote web, mobile, and MCP opens in the single global default profile, forcing users who work on multiple accounts or tenants to pick a profile manually on each tab.

## Decisions

### D1. Store `projectBrowserProfileId` in `ServerSettings` overrides, never `cocode.json`

[criterion:B03-CONTRACTS] Add `projectBrowserProfileId` (`BrowserProfileId | null`, default `null`) to `ServerSettings`, `PROJECT_SCOPED_SERVER_SETTING_KEYS`, and `ProjectSettingsOverrides`. Keep it out of `cocode.json` so machine-local profile UUIDs never leak into repositories, and omit it from `NULLABLE_PROJECT_SETTINGS_OVERRIDES` so setting `null` in project scope deletes the override and inherits the parent default. Resolve precedence through `resolveEffectiveBrowserProfileId` in `packages/contracts/src/browserProfile.ts`: explicit per-tab `profileId` wins, else a known `projectBrowserProfileId` (including `incognito`), else a safe fallback with `staleProjectProfileId` surfaced.

### D2. Expose read-only `preview.listProfiles` behind `AuthOrchestrationReadScope`

Expose `preview.listProfiles` behind `AuthOrchestrationReadScope` so remote web and mobile clients can read `ServerBrowser`'s `reported-profiles.json` catalog and display human-readable profile names.

### D3. Resolve omitted thread profiles on the server in `ServerBrowser`

[criterion:B03-SERVER-MCP] Resolve omitted `profileId` values on `WS_METHODS.previewOpen`, MCP `preview_open`, and MCP `preview_status` inside `ServerBrowser` using `ProjectionStoreV2` and `ServerSettingsService`, while preserving explicit caller `profileId` picks.

### D4. Route web, desktop, and mobile openers and settings through project profiles

[criterion:B03-WEB-OPENERS] [criterion:B03-SETTINGS-UI] Route web/desktop openers (`openPreviewSession`, `openUrlInPreview`, `openTerminalLinkInPreview`, `ElectronBrowserHost`) through `resolveProjectBrowserProfile` and `resolvePreviewOpenProfileId` (omitting `profileId` for persisted server tabs so the server resolves against `reported-profiles.json`), merge local and reported profiles in `PreviewView` and `RightPanelTabs`, and expose `"Project browser profile"` selectors with stale-profile notices and inherit reset in both web `IntegrationsSettings` and mobile `SettingsServerControlsRouteScreen`.

## Consequences

- Opening any browser tab, link, terminal URL, mobile streamed preview, or MCP browser session inside a linked project uses that project's profile without mutating explicit per-tab picks.
- Removing a custom profile never crashes a linked project; new tabs fall back to the default profile and project settings warn until the user picks a valid profile or resets.
- Machine-local profile UUIDs remain in server-side `ServerSettings.projectSettingsOverrides` and never enter checked-in `cocode.json` files.
