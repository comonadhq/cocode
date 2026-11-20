# 0020. CoCode Connect device trust lives in the environment

Status: Accepted
Date: 2026-11-20

## Context

CoCode Connect lets a device that has a session for the linked account reach a host through the relay.
The relay examines the account and asks the host to mint a one-time credential for the device's DPoP key.
Before this change, the host minted a credential that the device can spend at once.
So a stolen account session was enough to reach every linked host.

Upstream added device approval in a2edd281df and fixed a denial race in 3f5cc38805.
The relay signs the device's key thumbprint into each mint request.
In the host's answer, the relay examines only the thumbprint, the nonce, the credential and the expiry.
So the host can hold a device back without a relay change.

[ConnectDeviceTrust.tla](../../.astack/models/ConnectDeviceTrust.tla) models two device keys, the approval setting, credentials, trust, sessions and the exchange in flight.
Its ghost set `connectTrustAdmitted` holds the keys that an approver let in, and the keys that got in while approval was off.
Its [config](../../.astack/models/ConnectDeviceTrust.cfg) makes sure that every session and every trusted key is in that set.

The arrows below are the server operations `mint`, `approve`, `deny`, `spend` and `revoke`.
`mint` is `EnvironmentAuth.issueConnectCredential`, and `approve` is `approveConnectDevice`.
`deny` is `revokePairingLink` on a waiting request, `spend` is the DPoP token exchange, and `revoke` is `revokeConnectDevice`.

### D1. The environment stores the device keys it trusts, and the relay does not change

Migration 106 adds the table `auth_connect_devices` and the column `proof_key_thumbprint` on sessions.
It adds the columns `requires_connect_approval`, `requested_client_json` and `connect_denied` on pairing links.
It backfills no device.

Each DPoP exchange for CoCode Connect records its key.
Connect sessions last 1 hour and do not renew, so each device in use gets its trust back within approximately 1 hour.
Links and sessions from before 106 keep working. A revoke of a session from before 106 ends only that session.
Installed migration ids 1 to 105 do not change.

[criterion:AUTH-CONNECT-MIGRATION] Migration 106 keeps every link from before it spendable, gives old sessions no key, and trusts no device.

[criterion:AUTH-CONNECT-MIGRATION-ID] Device trust takes migration id 106, after every round 7 id.

#### Formal claim

`ConnectTrustInit` starts with no trusted key and no session. `ConnectTrustFinish` adds the spent key to `connectTrustTrusted`.
It adds the key to `connectTrustAdmitted` when `mint` issued the credential with approval off. `ConnectTrustTrustedAdmitted` holds in each reachable state. [ConnectDeviceTrust.tla](../../.astack/models/ConnectDeviceTrust.tla)

#### Category composition

`mint` maps a key and the setting to a credential. A credential from `mint` with approval off is a `free` credential.
`spend` maps a credential to a session and records the key. Trust is a set of keys, and equality compares that set.

#### Implementation correspondence

`ConnectTrustFinish` maps to the `trustConnectDevice` call in `exchangeBootstrapCredentialForAccessToken`.
The table is in [106_AuthConnectDevices.ts](../../apps/server/src/persistence/Migrations/106_AuthConnectDevices.ts), and its repository is [AuthConnectDevices.ts](../../apps/server/src/persistence/AuthConnectDevices.ts).

#### Verification

The 106 migration test migrates to 105 and writes a spent link, an unspent link and a session. Then it runs 106 and spends the unspent link.
The migration registry test keeps ids 1 to 105 and puts 106 after them. [106_AuthConnectDevices.test.ts](../../apps/server/src/persistence/Migrations/106_AuthConnectDevices.test.ts) · [integration-migrations.test.ts](../../.astack/integration-migrations.test.ts)

### D2. With approval required, an untrusted key waits until a client with `access:write` approves it

The server setting `requireConnectDeviceApproval` is off by default.
With it on, `mint` gives an untrusted key a 10-minute request. Retries get the same request, so the approver sees one code.

The pairing link repository spends a request only when the environment trusts its key.
The token endpoint answers a waiting device with 403 `connect_approval_pending`.
A denial stays until the request expires. An approver cannot deny a request that an approver already approved.

[criterion:AUTH-CONNECT-UNSPENDABLE] A waiting credential stays unspendable until the environment trusts its key, and nobody can deny an approved request.

[criterion:AUTH-CONNECT-PENDING-EXCHANGE] The token endpoint answers a waiting device with 403 `connect_approval_pending`.

[criterion:AUTH-CONNECT-MINT] The relay mint passes the host's approval setting to `issueConnectCredential`.

#### Formal claim

With `connectTrustRequired` true, `ConnectTrustMint` gives an untrusted key a `waiting` credential. It keeps a `waiting` or `denied` credential.
`ConnectTrustSpend` accepts `waiting` only for a trusted key. `ConnectTrustDeny` acts only on an untrusted key.
`ConnectTrustSessionsAdmitted` holds in each reachable state.

#### Category composition

When the setting requires approval and the environment does not trust the key, `mint` then `spend` gives a session only after `approve`.
`deny` maps a waiting credential to a dead one. `mint` after `deny` returns the dead one, so a second `deny` changes nothing for the device.

#### Implementation correspondence

`ConnectTrustMint` maps to `issueConnectCredentialLocked` in [EnvironmentAuth.ts](../../apps/server/src/auth/EnvironmentAuth.ts).
`ConnectTrustSpend` maps to the `requires_connect_approval` clause of `consumeAvailable` in [AuthPairingLinks.ts](../../apps/server/src/persistence/AuthPairingLinks.ts).
`ConnectTrustDeny` maps to the `revoke` statement in the same file. The mint reads the setting in [CloudLink.ts](../../apps/server/src/cloud/CloudLink.ts).

#### Verification

The repository test spends a waiting credential only after trust, and it cannot deny an approved request.
The HTTP test exchanges a waiting credential and gets 403. The mint test runs with the setting off and on.
[AuthPairingLinks.test.ts](../../apps/server/src/persistence/AuthPairingLinks.test.ts) · [http.test.ts](../../apps/server/src/auth/http.test.ts) · [CloudLink.test.ts](../../apps/server/src/cloud/CloudLink.test.ts)

### D3. A device revoke ends its trust, its sessions, its sockets and its unspent credentials, under one lock

A revoke of a session that has a key different from the caller's key revokes the whole device. Otherwise the device mints a new session at once.
`revoke` removes the trust and revokes each session of the key. It closes their sockets and revokes the unspent credentials of the key.
"Revoke all other clients" also removes the other trusted devices.

One lock orders `mint`, the DPoP `spend` and `revoke`. Without it, two mints can open two requests with one code.
Also, without it, a `revoke` between a `spend` and its trust has no effect.
When a Connect session and a pairing link from the same app share a key, a revoke of either one ends both.

[criterion:AUTH-CONNECT-APPROVAL-FLOW] Two mints at once share one request, and approval lets the device in.
A revoke of one session of the device ends all its sessions, its open sockets, its trust and its unspent credentials.

#### Formal claim

`ConnectTrustRevoke` requires `ConnectTrustLockFree`, so it never runs between `ConnectTrustSpend` and `ConnectTrustFinish`.
The mutation changes `/\ ConnectTrustLockFree` to `/\ TRUE` in `ConnectTrustRevoke`.
Then TLC finds the steps Mint, Approve, Spend, Revoke and Finish, and `ConnectTrustSessionsAdmitted` fails. `ConnectTrustOneExchangeAtATime` holds.

#### Category composition

`revoke` resets one key. After it, the key has no trust, no session and no live credential, as before its first `mint`.
`spend` and `revoke` do not commute, so the lock sets their order.

#### Implementation correspondence

`ConnectTrustLockFree` maps to `connectTrustLock`, a `Semaphore.make(1)` in [EnvironmentAuth.ts](../../apps/server/src/auth/EnvironmentAuth.ts).
`ConnectTrustRevoke` maps to `revokeConnectDevice`, `PairingGrantStore.revokeConnectDevice` and `SessionStore.revokeByProofKey`.
`revokeByProofKey` announces each revoked session, so its sockets close. [PairingGrantStore.ts](../../apps/server/src/auth/PairingGrantStore.ts) · [SessionStore.ts](../../apps/server/src/auth/SessionStore.ts)

#### Verification

The approval-flow test mints twice at once, approves and exchanges.
It waits on the socket of one session while it revokes the other session. Then it spends an older credential and gets a refusal.
The revoke-others case removes a trusted device. TLC runs the model and the mutant. [EnvironmentAuth.test.ts](../../apps/server/src/auth/EnvironmentAuth.test.ts)

### D4. Only a client with `access:write` changes approval, and agents never do

`requiredScopesForServerSettingsPatch` puts `requireConnectDeviceApproval` in the access branch, so only `access:write` changes it.
POST `/api/auth/connect-devices/approve` and `/api/auth/connect-devices/revoke` need `access:write`.
Never add `requireConnectDeviceApproval` to the MCP `PreferenceFields` or to the parameters of `cocode_environment_preferences_update`.
No MCP tool approves or revokes a device. An agent with that power defeats the guard against a stolen account.

`cocode auth connect-device list`, `approve <code>` and `revoke <code>` act on the one device that shows the code.
They go through the server when one runs. With no match or with more than one match, they change nothing and exit with an error.

[criterion:AUTH-CONNECT-SETTING-SCOPE] A settings grant without `access:write` cannot change device approval.

[criterion:AUTH-CONNECT-MCP-EXCLUDED] The agent preferences tool drops the device approval setting from its update.

[criterion:AUTH-CONNECT-APPROVE-SCOPE] The approve route refuses a caller without `access:write`, and it approves for a caller with it.

[criterion:AUTH-CONNECT-CLI-APPROVE] The CLI approves nothing for a shared code, and it approves the one matching device through the running server.

#### Formal claim

While approval is required, only `ConnectTrustApprove` and `ConnectTrustRevoke` change `connectTrustAdmitted`.
The model gives no other actor a way in, so the scope rules decide who can do these actions.

#### Category composition

The scope check is a guard in front of `approve`, `revoke` and the setting write.
It maps the scopes of a caller to the arrow or to a refusal, and it does not change the arrow.

#### Implementation correspondence

The guard is `requireEnvironmentScope(AuthAccessWriteScope)` in [http.ts](../../apps/server/src/auth/http.ts) and the access branch in [settings.ts](../../packages/contracts/src/settings.ts).
The MCP tool is in [tools.ts](../../apps/server/src/mcp/toolkits/environment/tools.ts), and the CLI is in [auth.ts](../../apps/server/src/cli/auth.ts).

#### Verification

The RPC authorization test refuses the setting without `access:write`. The MCP test sends the setting through the tool, and the tool drops it.
The HTTP test refuses a reader and accepts the owner. The CLI test approves a shared code and a single code.
[RpcAuthorization.test.ts](../../apps/server/src/auth/RpcAuthorization.test.ts) · [handlers.test.ts](../../apps/server/src/mcp/toolkits/environment/handlers.test.ts) · [pair.test.ts](../../apps/server/src/cli/pair.test.ts)

### D5. Clients see trust through the access snapshot, and only on hosts that advertise approval

The access snapshot carries `connectDevices`. A trust change publishes `connectDevicesChanged`, and the access stream then sends a full snapshot.
Older clients cannot decode a new incremental event, so the stream sends no such event.
The descriptor capability `connectDeviceApproval` tells clients that the host supports approval.
Older hosts decode the setting as false, so the setting alone cannot show which hosts support approval.

[criterion:AUTH-CONNECT-SNAPSHOT] The access snapshot carries the trusted devices, and a trust change sends a fresh snapshot.

#### Formal claim

The model has no client state. A client reads `connectTrustTrusted` after each change, so its view equals the server set after each snapshot.

#### Category composition

`snapshot` maps the server state to `AuthAccessSnapshot`.
One `snapshot` follows each trust arrow, so the client view after it equals the `snapshot` of the new state.

#### Implementation correspondence

`loadAuthAccessSnapshot` and the `connectDevicesChanged` branch are in [ws.ts](../../apps/server/src/ws.ts).
[ServerEnvironment.ts](../../apps/server/src/environment/ServerEnvironment.ts) sets the capability.

#### Verification

The WebSocket test reads the first snapshot and publishes `connectDevicesChanged`. Then it receives a snapshot with `connectDevices`. [ws.test.ts](../../apps/server/src/ws.test.ts)
