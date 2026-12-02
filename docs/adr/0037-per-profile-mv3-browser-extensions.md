# 0037. Per-profile MV3 browser extensions use runtime-owned immutable stores and on-demand full Chrome

Date: 2026-12-02

Status: Accepted

## Context

CoCode users need Manifest V3 browser extensions (password managers, devtools, ad blockers, auth helpers) inside CoCode's built-in Desktop Electron preview and `ServerBrowser` streamed browser. `chrome-headless-shell` cannot load extensions, Electron requires unpacked extension directories loaded per persistent partition on every launch, and `ManagedPolicy` must let organizations turn extensions off cleanly across every host.

## Decisions

### D1. Runtime-owned immutable installs sharing one MV3 importer

[criterion:B04-CONTRACTS] Share one MV3 importer and immutable version registry in `packages/shared` for unpacked directories, `.zip`, `.crx`, and confirmed Chrome Web Store installs. Publish immutable content-addressed version directories on the host running the browser. Desktop binds enabled versions to `(environmentId, profileId)` and reconciles them in the Electron session before guest attachment. `ServerBrowser` binds enabled versions to `profileId` within the environment. Both runtimes reject `incognito` profiles and fail closed on `ManagedPolicyLimits.browserExtensions === false` before staging, committing, toggling, updating, or launching.

### D2. CRX3 signature verification, Google publisher proof, and artifact-bound confirmation

[criterion:B04-IMPORTER] Parse CRX3 protobuf headers with bounded wire decoding in `verifyCrx3` and verify every RSA-PKCS1-SHA256 and ECDSA-SHA256 proof over Chromium's exact `CRX3 SignedData\0` signed payload, matching `SignedData.crx_id` to a verified signer SPKI digest. For Chrome Web Store installs, parse IDs via `parseChromeWebStoreInput` only from bare 32-character IDs or `https://chromewebstore.google.com` / `https://chrome.google.com/webstore` detail URLs, validate every HTTPS redirect host against Google download domains, require Google's `kPublisherKeyHash` (`ecdsa_2017_public`) publisher proof, enforce `manifest_version === 3` plus traversal/symlink/size bounds, and bind install confirmation to the staged token and requested permissions.

### D3. Manual updates with fresh confirmation on expanded permissions

Support manual extension updates in `B04` through the same verification pipeline. Compute newly requested permissions with `computeExpandedPermissions`; when an update requests any permission or host permission not granted on the installed version, return `confirmation-required` with a new staging token instead of activating silently.

### D4. On-demand full Chrome for Testing, safe macOS `.app` symlinks, Desktop protocol denials, and Linux AppArmor

[criterion:B04-DESKTOP] [criterion:B04-SERVER-CLI] [criterion:B04-UI-PROOF] Keep `chrome-headless-shell` for `HtmlRender`, `incognito`, isolated agent tabs, and zero-extension profiles. Download full Chrome for Testing (`158.0.8127.88`) with pinned SHA-256 checksums on demand only for persistent profiles with active extensions, validating macOS `.app` relative symlinks in memory before creating them after regular files. Launch full Chrome with `--headless=new`, `--load-extension`, and `--disable-extensions-except` while ignoring Playwright's `--disable-extensions`, and serialize non-destructive context restarts without deleting profile cookies. On Desktop, add `"chrome-extension:"` to both `NEVER_EXTERNAL_PROTOCOLS` and `IN_PLACE_DENIED_PROTOCOLS`, and reload affected guests on unload. On Linux, expose `cocode browser setup --extensions` to provision `/etc/apparmor.d/cocode-chrome` and never silently downgrade sandboxing. Expose extension management in Web `Settings -> Browser` and Mobile `Settings -> Threads` with explicit permission confirmation and policy enforcement.

## Consequences

- Zero-extension environments incur no extra binary download or memory overhead.
- Desktop and `ServerBrowser` enforce identical MV3, zip-slip, CRX3, publisher-proof, Incognito, and `ManagedPolicy` invariants from one shared package.
- Full `chrome.action` toolbar popup chrome and background update polling remain out of scope for `B04`.
