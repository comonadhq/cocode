# 0033. Mobile preview fallback opens a server tab under scopes, and composer uploads use foreground main-queue tasks

Status: Accepted
Date: 2026-12-02

Issue #91 left a fallback defect in `LocalPreviewRouteScreen`: opening a new streamed browser tab from an unroutable load omitted `runtime: "server"`, so `serverBrowserTabsAtom` ignored the tab and `BrowserPreviewRouteScreen` closed immediately. `WS_METHODS.previewOpen` also had no entry in `CLIENT_GUARDED_RPC_SCOPES`, leaving the client permission atom permanently true.

Issue #121 crashed `CoCode` on iOS with `SIGTRAP` (`_dispatch_assert_queue_fail`) as soon as a user attached a photo or file. `attachmentUpload.ts` called `file.upload` without `sessionType`, which defaulted to iOS background `URLSession` in `expo-file-system@58.0.15`, while `FileSystemModule.swift` registered `FileSystemUploadTask.start` without `.runOnQueue(.main)`. Calling `ExpoAppDelegateSubscriberRepository.getSubscriberOfType` from `expo.modules.AsyncFunctionQueue` tripped Swift's `@MainActor` isolation assertion, and `FileSystemUploadTask.swift` also mutated `cancelled` across the JS thread and upload queue without a lock.

## Decisions

### D1. Mobile preview fallback passes `runtime: "server"`, enforces scopes, and holds pending reconciliation

`CLIENT_GUARDED_RPC_SCOPES` maps `WS_METHODS.previewOpen` to `AuthPreviewOperateScope`. `LocalPreviewScreen` checks `preview:operate` at render and dispatch before creating a new streamed tab (`runtime: "server"`), while opening an existing streamed tab requires `orchestration:read` only and grants no input authority. `LocalPreviewScreen` deduplicates repeated taps while an open request is in flight, passes an `AbortSignal` to cancel `openStreamedTab` on blur or unmount, and drops any late reply. `BrowserPreviewRouteScreen` keys `BrowserPreviewScreen` by environment, thread, and requested tab, triggers a fresh tab refresh (ignoring `waiting` snapshots in `refreshCount`), and holds the requested `initialTabId` across cached empty or older tab lists until the tab arrives or a post-mount refresh settles.

- [criterion:B01-PREVIEW-GUARD] `CLIENT_GUARDED_RPC_SCOPES` enforces `AuthPreviewOperateScope` on `WS_METHODS.previewOpen` at UI, dispatch, and server boundaries.
- [criterion:B01-PREVIEW-AUTH-RACE] Revoking `preview:operate` after render blocks new tab creation at dispatch and raw server RPC, while existing streamed tab viewing requires `orchestration:read` only.
- [criterion:B01-PREVIEW-RUNTIME] Tapping "Open in streamed browser" from a thread or inspector preview without an existing `tabId` sends `runtime: "server"`, deduplicates repeated taps, aborts on blur or unmount, and drops late navigation.
- [criterion:B01-PREVIEW-RECOVERY] `BrowserPreviewRouteScreen` holds a newly requested `initialTabId` across cached empty or older tab lists until a fresh non-waiting post-mount list settles, then selects the remaining latest tab or closes if empty.

### D2. Mobile composer uploads use foreground sessions and synchronized main-queue native upload tasks

`prepareTurnAttachments` in `apps/mobile/src/lib/attachmentUpload.ts` passes `sessionType: "foreground"` on `file.upload`, re-checks cancellation and `orchestration:operate` after inline temp staging and after reference persistence, suppresses post-abort progress callbacks, and releases leases synchronously on abort while `AttachmentUploadLease.release` returns a shared cleanup promise. `patches/expo-file-system@58.0.15.patch` (built from source on iOS via `expo.autolinking.buildFromSource`) adds `.runOnQueue(.main)` to `FileSystemUploadTask`'s `AsyncFunction("start")` and locks `task` plus `cancelled` under one `Mutex<TaskSlot>` so `start`, `cancel`, `sharedObjectWillRelease`, and `cleanup` settle once without queue races.

- [criterion:B01-UPLOAD-NOCRASH] Mobile photo and file composer uploads use `sessionType: "foreground"` and main-queue synchronized `FileSystemUploadTask.start`, completing with HTTP 204 and zero crashes on iOS.
- [criterion:B01-UPLOAD-INTERRUPT] Cancel-before-start during staging, cancel-at-completion, foreground interruption, permission loss, and persistence failures settle once, preserve local bytes, release unused server uploads once, and stay retryable in the original environment.

## Formal claim and verification

`.astack/models/MobileFallbackAndUpload.tla` (with `.astack/models/MobileFallbackAndUpload.cfg`) models both the mobile preview fallback state machine (`TapOpenNewFallback`, `TapOpenExistingTab`, `FallbackReplyArrives`, `EvaluateBrowserScreenClose`) and the foreground main-queue upload lifecycle (`StartUploadStaging`, `BeginNativeUpload`, `CancelUpload`, `NativeUploadComplete`, `RetryFailedUpload`). Its invariants are `TypeOK`, `FallbackAlwaysUsesServerRuntimeAndGuardsAuth`, `FallbackHoldsPendingTabAndDropsLateNav`, and `UploadRunsForegroundOnMainAndSettlesOnce`. Mutating `EvaluateBrowserScreenClose` to close before a post-mount refresh settles violates `FallbackHoldsPendingTabAndDropsLateNav`.

Verification ran focused unit and React tests across `packages/client-runtime`, `apps/server`, and `apps/mobile`, plus a live iPhone 17 (iOS 27.2) simulator walk reproducing both photo and file `SIGTRAP` crashes before the fix and verifying 4 of 4 uploads (`repro-photo.png`, `IMG_0111.jpg`, `repro-doc.txt`, `repro-2mb.txt`) and the `#91` fallback stream with 0 crashes after rebuilding the native client (`fingerprint: 0319d8ef8ab9ffa36eabc70933a886a5260fb41a`). Real iPhone TestFlight verification remains open on GitHub issues `#91` and `#121`.
