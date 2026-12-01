# 0028. Connect approval policy enforcement, subject-scoped revocation, and Tailscale Serve ownership

Status: Accepted
Date: 2026-12-01
Supersedes: none

## Context

Four cross-boundary constraints govern CoCode Connect approval, managed policy enforcement, and Tailscale Serve cleanup:

1. Managed policy `limits.connect = false` previously relied on client UI gates for Connect device approval and lacked a fail-closed guard inside `ManagedEndpointRuntime`.
2. Turning `requireConnectDeviceApproval` off (either at startup or via RPC or `settings.json` edit) left waiting requests stuck until their 10-minute expiry, and revoking a device key cascaded across non-Connect `one-time-token` sessions sharing that proof key or allowed a DPoP caller to lock itself out.
3. Web and mobile Connect device settings need one shared row and policy model (`@cocode/client-runtime/connect-devices`) with per-subscriber `current` device tagging.
4. `tailscale serve` mappings outlive crashes and policy changes, but unconditional `tailscale serve ... off` or probing `tailscale` on every startup risks removing pre-existing manual routes or adding subprocess latency when CoCode never published a route.

## Decisions

### D1. Server approval and `ManagedEndpointRuntime` fail closed under `limits.connect = false`

`EnvironmentAuth.approveConnectDevice` checks `ManagedLimits.allowsConnect` and fails with `ManagedPolicyRefusedError`, which HTTP `/api/auth/connect-devices/approve` maps to 403 `EnvironmentHttpForbiddenError` and `cocode auth connect-device approve` refuses before code lookup; deny and revoke stay open so operators can always remove access.
`ManagedEndpointRuntime` guards all non-null operations (`applyConfig`, `reconcileConfig`, `superviseConnector`, `installPinnedRelayClient`, `retryPinnedRelayClientInstall`, `switchToHttp2`, and `requestRecovery`) with `ManagedLimits.managedEndpointConfigAllowedBy`, returning non-retryable `managed-by-policy`, while `applyConfig(null)` teardown remains permitted and supersedes in-flight installs, crash restarts, and stale recovery.

[criterion:S2-AUTH-3] Under `limits.connect = false`, Connect device approval refuses with 403 on HTTP and fails with `ManagedPolicyRefusedError` in the CLI while leaving trust and grants intact, and authorized deny and revoke remain available on server and shared client row models.

[criterion:S2-RUNTIME-1] Under `limits.connect = false`, non-null `ManagedEndpointRuntime` operations refuse without retries or restart loops, while `applyConfig(null)` teardown stops the connector and supersedes held installs and stale recovery.

### D2. Connect revocation cascades only on `cloud-connect` sessions, blocks DPoP self-revoke, and marks `current` per subscriber

`revokeSession` and `revokeClientSession` cascade to `revokeConnectDevice` only when the target session has subject `cloud-connect` and a proof key thumbprint, and `revokeByProofKey` and `revokeUnspentByProofKey` filter by `subject = 'cloud-connect'` so `one-time-token` pairing-link sessions and grants sharing the same proof key survive untouched.
HTTP `/api/auth/connect-devices/revoke` rejects revoking the caller's own DPoP proof key with 403 `current_device_revoke_not_allowed`, while bearer and offline CLI callers carry no device proof key and can revoke any device.
`loadAuthAccessSnapshot` tags `AuthConnectDevice.current = true` per subscriber on initial and refreshed access snapshots, and `@cocode/client-runtime/connect-devices` derives waiting and trusted row actions across write grants, managed policy, and `current` state for web and mobile.

[criterion:S2-AUTH-4] DPoP self-device revoke returns 403 `current_device_revoke_not_allowed`, bearer and CLI callers revoke other devices normally, and initial and refreshed access snapshots tag `current` exclusively for each subscriber's own proof key while web omits self-revoke for the current device.

[criterion:S2-AUTH-5] Connect session and device revokes remove only `cloud-connect` trust, sessions, sockets, and unspent grants across online and offline paths, leaving `one-time-token` sessions and grants on the same proof key intact and preserving ADR 0020 D3 same-caller-key behavior.

[criterion:S2-AUTH-6] Spend and revoke serialize under `connectTrustLock` in both orders, and a failed or interrupted session revocation leaves Connect state consistent so a retry completes revocation and notifies live subscribers.

### D3. Startup and live approval transitions release waiting Connect requests under `connectTrustLock`

`EnvironmentAuth` subscribes to `ServerSettingsService.subscribeChanges` before startup reconciliation and checks the live `requireConnectDeviceApproval` setting under `connectTrustLock` during `issueConnectCredentialLocked` and `releaseWaitingConnectRequests`.
When approval starts off or transitions to off (via RPC save or `settings.json` file edit), waiting requests are marked revoked with `connect_denied = 0` so each waiting device obtains a free credential on its next check, while explicit denials (`connect_denied = 1`) and approved unspent grants stay intact, duplicate off events emit removal at most once per changed row, transient DB write errors retry with bounded backoff, and delayed off events never release grants created after approval turns back on.

[criterion:S2-AUTH-1] Mint, approve, and waiting-request release serialize under `connectTrustLock` so a committed off setting leaves no stale waiting grant and a delayed off event never releases a request minted after approval turns back on.

[criterion:S2-AUTH-2] Startup reconciliation and `subscribeChanges` (RPC saves, `settings.json` edits, duplicate off emissions, and transient DB write failures) release waiting requests with `connect_denied = 0` and emit removal once per changed row while preserving explicit denials and approved unspent grants.

### D4. `TailscaleServeOwnership` tracks verified CoCode Serve routes and sweeps before bind

[tailscale.ts](../../packages/tailscale/src/tailscale.ts) persists CoCode-created Serve route provenance under the server state directory with cross-process lock serialization and atomic writes, leaving pre-existing manual routes unrecorded (`borrowed`).
On every server start, `prepareServerStartup` runs `sweepRecorded` after acquiring server ownership and before `ManagedLimits.checkServerReachability` or HTTP bind; when no record exists it spawns zero `tailscale` subprocesses.
Before running `tailscale serve ... off`, `TailscaleServeOwnership` verifies the live MagicDNS hostname, mount path, port, and local target, retaining unresolved records on hostname mismatch or unreadable status and preventing stale shutdown releases from removing a newer publisher's route.

[criterion:S2-SERVE-1] `TailscaleServeOwnership` handles pre-existing manual routes without recording ownership, clears abandoned intent when no live route exists, retains ambiguous matches with a diagnostic, and sweeps confirmed CoCode routes cleanly.

[criterion:S2-SERVE-2] Concurrent `server.ts` and `cli/pair.ts` writers serialize per state directory, preserve unrelated port entries, and reject stale shutdown releases when owner or live target changed.

[criterion:S2-SERVE-3] `sweepRecorded` spawns zero `tailscale` subprocesses when no record exists, refuses destructive `off` calls on MagicDNS mismatch or unreadable status, and cleans up confirmed routes after ownership lock acquisition and before reachability refusal or HTTP bind.

#### Proof contract

[ConnectPolicyAndServe.tla](../../.astack/models/ConnectPolicyAndServe.tla) ([config](../../.astack/models/ConnectPolicyAndServe.cfg)) models managed Connect approval and runtime enforcement (`managedEndpointConfigAllowedBy`), shared Connect device row derivation (`connectDeviceRows`), `cloud-connect` vs. `one-time-token` revocation isolation, DPoP self-revoke rejection, waiting-request release ordering under `connectTrustLock`, and `TailscaleServeOwnership` (`makeTailscaleServeOwnership`) recovery and verification, verifying `TypeOK`, `PolicyBlocksConnectApproval`, `PolicyBlocksRuntimeStart`, `ConnectRevokeSparesPairingLinks`, `ServeNeverClosesManualOrMismatch`, and `TrustedUnspentCoherence` with no category laws declared.
The [controls matrix](../../.astack/s2-connect-controls.json) links all ten criteria to their unit, HTTP, WebSocket, CLI, Tailscale, and Chromium browser tests.
