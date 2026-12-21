# iOS startup and CoCode Connect recovery

## Observable behavior

- [criterion:IOS-START] The client calls `initializeGT` with `I18N_GT_CONFIG` after the polyfills and before the catalog creates a saved connection.
- [criterion:IOS-PROFILE] On iOS, `AccountView` takes an `onClose` callback and renders an inline header without a route. The shared `IconButton` has a minimum size of 44 points.
- [criterion:IOS-TOKEN] The `getToken` method of `createSessionReader` returns `Promise<string | null>`. A temporary failure rejects with the original error. A missing or obsolete session gives no token.
- [criterion:IOS-RESUME] The `list` operation takes a refresh mode and updates `RelayEnvironmentDiscoveryState`. One foreground pass reads one list and requests each host status once. Only the current owner and registry can publish a reply.
- [criterion:AUTH-CONNECT-WAIT-REEXCHANGE] Given an environment, session and device key, `exchangeDpopToken` reuses a live waiting credential. Each host check uses a fresh proof. Approval permits one socket. Denial prevents access.
- [criterion:IOS-RECOVERY] A route change can restore an authorized connection. A late result cannot give access to another session or restore a removed environment.
- [criterion:RELAY-RECOVERY] The managed connector respects transport policy and shuts down on handoff. It can switch from QUIC to HTTP/2. A failed HTTP/2 registration restores automatic transport.
- [criterion:SSH-RECOVERY] An SSH reconnect respects server ownership and launch locks. Both launchers wait for a local server when another machine leaves a stale claim in a shared home.
- [criterion:IOS-MODEL-SHEET] On iOS, `formSheetDetents` returns only full height for an initial fraction above 0.9. Lower stops remain available through 0.9.
- [criterion:RELAY-DIRECTORY] The `verifiedDigests` operation returns only the digest of an eligible address for an allowed account. Each approval permits one link.
- [criterion:RELAY-PREFLIGHT] Only production uses the hosted database. Before the first migration write, `applyRelayMigrations` must call the directory with the Worker role.
- [criterion:IOS-FAULTS] Independent controls distinguish startup, sheet, token, list and approval failures. Client request counts cannot identify the cause of an HTTP 500 response or a native hang.

## Observations and limits

Startup loads local configuration before the first catalog message. The sheet needs no network reply to close.
Session restoration reads storage and can contact the account service. A temporary failure leaves restoration available.
Discovery reads the owner and generation, requests a list, then compares the owner before each status update.

Authorization examines the session, key and clock. A new credential needs a relay request and a matching host descriptor.
The host must accept the proof before the client can save access. A pending result stays in memory.
The client examines ownership before and after storage. It removes an obsolete write only if that value still owns the entry.

The route sheet uses fractions of the safe height. The model uses whole percentages at the boundary.
Device tests cover a drag with the keyboard open, dismissal, a second presentation and a fold change.

The relay examines the account list before it calls the private function. The owner reads the account and compares the ban expiry to the database clock.
Only active accounts with confirmed addresses can return a digest.
Missing access or a policy that filters the owner must produce a directory error. The Worker cannot read account rows.

Production uses the same connection for the directory check and migrations. Failure ends the operation before any migration write.

Compare the result or first failure and the order of effects for each operation.
The model uses one ownership change and one approval wait at a time.
Runtime tests cover actual durations, host refusal, storage and distinct keys. Simulator checks cover presentation and touch size.
