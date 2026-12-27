# 0040. Browser extension runtime, toolbar controls, native messaging, and per-profile Hard Stop

Status: Accepted
Date: 2026-12-27
Supersedes: none
Amends: none

## Context

[ADR 0037](./0037-per-profile-mv3-browser-extensions.md) introduced per-profile Manifest V3 browser extension installation and loading, but extensions could not yet operate like a normal browser: Electron does not provide `chrome.action` popups, `chrome.tabs`, `chrome.windows`, `chrome.contextMenus`, `chrome.commands`, or `chrome.runtime.connectNative`; `ServerBrowser` had no way to trigger extension actions or stream popups to remote Web and Mobile clients; and users had no fast kill switch to halt all extensions without losing per-extension enable flags.

## Decisions

### D1. Unified runtime contract with dual backends

Both Desktop and `ServerBrowser` implement the same contract in [browserExtension.ts](../../packages/contracts/src/browserExtension.ts) (install metadata with bounded raster icons up to 64 KB, popup/options/command metadata, action triggering, popup closing, options opening, and per-profile `suspended` state).

- **Desktop** runs a CoCode-owned Electron 44 MV3 extension host ([DesktopExtensionHost.ts](../../apps/desktop/src/preview/DesktopExtensionHost.ts)) with an isolated extension preload ([extension-preload.ts](../../apps/desktop/src/extension-preload.ts)) scoped to `chrome-extension://*/*` frames and service workers (never injected into web pages), anchored borderless popup windows, verified extension page tabs, and `chrome.contextMenus` integration.
- **ServerBrowser** launches full Chrome with `--enable-unsafe-extension-debugging` over Playwright's `--remote-debugging-pipe` (zero TCP debug ports), triggers actions via CDP `Extensions.triggerAction`, streams interactive popups over `/api/preview-stream/extension-popup/ws` gated by `AuthPreviewOperateScope`, adopts verified `chrome-extension://` tabs, and keeps extension tabs invisible to all agent automation tools.

### D2. Per-profile Hard Stop orthogonal to per-extension enabled flags

`registry.json` v2 persists `suspended: boolean` per persistent profile (lazily migrated from v1). Toggling Hard Stop stops the runtime immediately (closing active popups and extension tabs, terminating Desktop native messaging hosts, and downgrading `ServerBrowser` back to headless shell while suspended) without modifying individual extension `enabled` flags. Resuming restarts every previously enabled extension.

### D3. Opt-in Desktop Native Messaging

`nativeMessagingEnabled` defaults to `false` per persistent profile and requires both `limits.browserExtensions` and `limits.browserExtensionNativeMessaging` managed-policy checks to pass. When enabled, [DesktopNativeMessaging.ts](../../apps/desktop/src/preview/DesktopNativeMessaging.ts) resolves verified OS native messaging host manifests (`allowed_origins`), spawns executables directly (`shell: false`, 4-byte length-prefixed JSON framing), and suppresses popup blur-dismiss while native activity is in flight (such as macOS Touch ID for 1Password). CoCode never edits OS native host allowlists automatically.

### D4. Human-only controls across surfaces

All extension runtime actions require `AuthPreviewOperateScope`, reject when an agent holds tab control, fail closed when a remote client invokes a `ServerBrowser` extension action on a Desktop-hosted tab, and expose zero MCP tools. Untrusted web pages remain blocked from navigating to `chrome-extension://`, and `incognito` profiles and iOS `WKWebView` local previews never load extensions.

## Domain and effects

Terms. Browser extension, Browser profile, Environment, Client

None. This ADR extends the existing browser extension context modeled in [BrowserExtensions.tla](../../.astack/models/BrowserExtensions.tla) rather than introducing a new orchestration aggregate.

## Consequences

- Password managers such as 1Password can open anchored popups on Desktop or streamed popups on Web and iOS, query active tabs, fill credentials, and (with opt-in Desktop Native Messaging plus user-configured OS allowlist) unlock via biometrics.
- Users can pin extension actions to the browser toolbar, open the Extensions menu or iOS Extensions sheet, or trigger `preview.toggleExtensionsHardStop` from a keybinding or the Command Palette.

## Alternatives considered

- Adopting `electron-chrome-extensions`. Rejected because it relies on Electron 44-incompatible internal hooks and broad preload injection rather than a minimal CoCode-owned host.
- Enabling Desktop Native Messaging by default or editing 1Password's OS allowlist automatically. Rejected to keep OS process spawning explicit, auditable, and policy-gated.
- Exposing Chrome's `--remote-debugging-port` TCP socket for `ServerBrowser` CDP extension triggers. Rejected in favor of Playwright's `--remote-debugging-pipe` with zero listening TCP ports.
