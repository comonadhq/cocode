# 0021. The server reads one managed policy and enforces it for every client

Status: Accepted
Date: 2026-11-20

## Context

An organization that deploys CoCode needs limits that a user cannot turn off on the machine.
Upstream added a managed policy in d897d3f3f0 and later commits. A root-owned JSON file or a macOS configuration profile holds it.
This ADR records the server side of the CoCode port. The clients lane adds the desktop, web and iOS parts to this ADR.

The policy document has `schemaVersion`, `organization`, `supportUrl`, `settings` and `limits`.
The limits are `maxRuntimeMode`, `clients`, `connect`, `webhookTasks`, `browserCookieImport`, `previewTunnel`, `providers` and `updates.mode`.
The server reads the policy once at startup. Clients get a summary that holds the locked paths and the limits, and no setting values.

[ManagedPolicy.tla](../../.astack/models/ManagedPolicy.tla) models two threads, one Connect device key and one locked setting.
Its ghost set `policyLegacy` holds the threads whose mode was above the ceiling before the server started.
Its [config](../../.astack/models/ManagedPolicy.cfg) sets the ceiling to mode 1 of the modes 0 to 3.

The arrows below are the server operations `read`, `decide`, `lock`, `vet`, `refuse`, `clamp`, `unlink`, `revoke` and `fingerprint`.
`read` is `readManagedPolicy`, and `decide` is `ManagedPolicy.fromDocument`.

`lock` is `applyLocks` with `applyLimits`, and `vet` is `vetWrite`. `refuse` is each check that fails with a policy error.
`clamp` lowers a mode to the ceiling. `unlink` and `revoke` remove a Connect link and paired clients at startup.
`fingerprint` is `ManagedPolicy.loadedPolicy`.

### D1. The policy comes from one CoCode source, and two sources stop the server

The server reads `/Library/Application Support/CoCode/policy.json` on macOS and `/etc/cocode/policy.json` on Linux.
On macOS it also reads the configuration profile domain `uk.co.comonad.cocode` from `/Library/Managed Preferences` through `/usr/bin/plutil`.
That domain is `BRAND_BUNDLE_ID`. Administrators put it in MDM profiles, so a later rename breaks deployed profiles.
CoCode ships no Windows build, so the port has no Windows path, registry reader or Group Policy template.

A file and a profile together stop the server with exit code 77. The server does not merge them.
A source that the server cannot read or decode also stops it with exit code 77.
`COCODE_DEV_MANAGED_POLICY_PATH` works only on the dev channel. A release build ignores it, so a user cannot point the server at another file.

[criterion:POLICY-SOURCES] The reader finds the policy at the CoCode file paths and in the `uk.co.comonad.cocode` profile, also in its MCX form.

[criterion:POLICY-TWO-SOURCES] A profile beside a policy file, or a profile that `plutil` cannot read, stops startup with exit code 77.

#### Formal claim

The model starts in phase `boot`. `PolicyBoot` is the only way to phase `running`, and every enforcement action needs phase `running`.
So no client action runs before the server decides the policy. The source rules are outside the model, and the tests check them.

#### Category composition

`read` maps a platform to no policy, one document, or an error. Two sources map to the error, never to a merge.
`decide` maps a document to the policy service or to an error. `read` then `decide` is the startup arrow, and an error ends startup.

#### Implementation correspondence

`read` is `readManagedPolicy` in [managedPolicyFile.ts](../../packages/shared/src/managedPolicyFile.ts).
`ManagedPolicyFileError` carries `Runtime.errorExitCode` 77, which `SERVER_EXIT_CODE_MANAGED_POLICY` names.
`ManagedPolicy.make` chooses the dev path or the system sources in [ManagedPolicy.ts](../../apps/server/src/policy/ManagedPolicy.ts).

#### Verification

The reader test runs with a fake file system and a fake `plutil`. It reads each source and the MCX form, and it refuses two sources.
[managedPolicyFile.test.ts](../../packages/shared/src/managedPolicyFile.test.ts)

### D2. A key that CoCode cannot enforce stops the server

The schema decodes with excess properties refused. An unknown key can be a restriction that this build cannot enforce.
CoCode drops `limits.telemetry`, because CoCode has no product analytics. It drops `updates.feedUrl` and `updates.allowNightly`, because CoCode ships stable releases from the signed-in feed.
It drops the Kiro driver, because CoCode has no Kiro provider. A policy that sets any of these stops the server with exit code 77.

[criterion:POLICY-FORK-KEYS] The server refuses a policy with `limits.telemetry`, `updates.feedUrl` or `updates.allowNightly`, and the reason names the key.

[criterion:POLICY-UNKNOWN-DRIVER] The server refuses a policy that names `kiro`, or another driver this build does not know.

#### Formal claim

The model has no document parser. `PolicyInit` stands for a decoded policy that the server can enforce, so every state of the model is an enforced policy.

#### Category composition

`decide` is total on the document schema of this build and fails on every other input.
A document with an extra key is outside the schema, so `decide` maps it to the error and never to a partial policy.

#### Implementation correspondence

`ManagedPolicyDocument` in [managedPolicy.ts](../../packages/contracts/src/managedPolicy.ts) has no removed key.
`decodeDocument` uses `onExcessProperty: "error"`. `makeManagedProviders` refuses an unknown driver in [managedProviders.ts](../../apps/server/src/policy/managedProviders.ts).

#### Verification

The reader test sends each removed key and reads the schema path in the reason. The service test sends `kiro` in `allowedDrivers`.
[managedPolicyFile.test.ts](../../packages/shared/src/managedPolicyFile.test.ts) · [ManagedPolicy.test.ts](../../apps/server/src/policy/ManagedPolicy.test.ts)

### D3. Locks and defaults lie over settings reads, and the server never writes a policy value

Policy defaults fill keys that the settings file leaves out, before the server decodes the file.
Locks and provider pins lie over each read. A write that moves a locked path fails with `write-managed-setting`.
A write that echoes the locked value keeps the stored user value. So the user's own settings come back when the policy goes.

Enabling a driver that the allow-list leaves out fails with `use-disallowed-provider`. The registry lists the driver's existing instances as unavailable with the policy reason.

[criterion:POLICY-LOCKED-SETTING] A write to a locked setting fails, and the user's own value stays in the settings file.

[criterion:POLICY-DISALLOWED-PROVIDER] Enabling a driver that the policy leaves out fails, also for one project.

[criterion:POLICY-BLOCKED-DRIVER] An instance of a blocked driver is unavailable with the policy reason, and the driver does not run.

#### Formal claim

`PolicyReadSetting` sets `policyRead` to the locked value. `PolicyWriteSetting` accepts only the locked value and keeps `policyStored`.
`PolicyLockedRead` and `PolicyUserValueKept` hold in each reachable state.

#### Category composition

`lock` maps stored settings to effective settings. `lock` after `lock` equals `lock`, so a second read gives the same view.
`vet` maps the stored settings and a candidate to the settings to store, or to a refusal. The settings to store keep the stored values at locked paths.

#### Implementation correspondence

`toEffective` in [serverSettings.ts](../../apps/server/src/serverSettings.ts) applies `applyLocks` and `applyLimits`.
`updateAndPersistSettings` runs `vetWrite` for settings and providers before it stores secrets.
`blockedReason` in [ProviderInstanceRegistry.ts](../../apps/server/src/provider/ProviderInstanceRegistry.ts) lists a blocked instance as unavailable.

#### Verification

The settings test reads, writes and reads the file under a policy. The registry test builds an instance of a blocked driver.
[serverSettings.test.ts](../../apps/server/src/serverSettings.test.ts) · [ProviderInstanceRegistry.test.ts](../../apps/server/src/provider/ProviderInstanceRegistry.test.ts)

### D4. No thread is created, switched or run above the runtime-mode ceiling

The orchestrator judges the planned events of each command. It refuses a command that creates or switches a thread above the ceiling.
It also refuses a run on a thread above the ceiling. Such a thread can exist from before the policy.
A refusal records no receipt, so the same command goes through after the user lowers the mode. A queue that waited above the ceiling starts when the mode goes down.

The runtime policy refuses a resumed turn above the ceiling. MCP callers narrow to the ceiling, and the Claude adapter drops a mode switch from a session approval.
The ACP adapter bounds a picked session mode. Imported sessions and scheduled tasks start at or under the ceiling.

[criterion:POLICY-CEILING-MODE] The orchestrator refuses a thread created or switched above the ceiling, and it allows a switch to the ceiling.

[criterion:POLICY-CEILING-RAISED-THREAD] A thread above the ceiling runs no turn until the user lowers its mode.

[criterion:POLICY-CEILING-QUEUE] Lowering the mode starts the queue that waited above the ceiling.

[criterion:POLICY-CEILING-TURN] The runtime policy refuses a turn above the ceiling and passes the ceiling to the adapter.

[criterion:POLICY-CEILING-CLAUDE-MODE] A session approval under a ceiling keeps the rule and drops Claude's mode switch.

[criterion:POLICY-CEILING-IMPORT] Imported agent sessions take the project default, lowered to the ceiling.

[criterion:POLICY-TASK-CEILING] The scheduler refuses to save or enable a task above the ceiling, and a disabled task stays editable.

#### Formal claim

`PolicyCreate` and `PolicySetMode` need `m <= PolicyCeiling`, and `PolicyStart` needs `policyMode[t] <= PolicyCeiling`.
`PolicyRunsUnderCeiling` and `PolicyAboveCeilingIsLegacy` hold in each reachable state.
The mutation changes `/\ policyMode[t] <= PolicyCeiling` to `/\ TRUE` in `PolicyStart`.
Then TLC finds the steps LegacyThread, Boot, Enqueue and Start, and `PolicyRunsUnderCeiling` fails.

#### Category composition

`refuse` maps a command and its planned events to the same events or to a refusal. It depends only on the events and the committed modes.
`clamp` maps a mode to the broadest allowed mode. `clamp` after `clamp` equals `clamp`, and a mode under the ceiling maps to itself.

#### Implementation correspondence

`runtimeModeCeilingRefusal` and `narrowToCeiling` are in [DispatchModeLimit.ts](../../apps/server/src/orchestration-v2/DispatchModeLimit.ts).
`refuseAboveRuntimeModeCeiling` and the queue wait are in [Orchestrator.ts](../../apps/server/src/orchestration-v2/Orchestrator.ts).
`refuseAboveCeiling` is in [RuntimePolicy.ts](../../apps/server/src/orchestration-v2/RuntimePolicy.ts), and `withRuntimeModeCeiling` is in [McpInvocationContext.ts](../../apps/server/src/mcp/McpInvocationContext.ts).

#### Verification

The dispatch tests create, raise, lower and queue threads under a ceiling of `auto-accept-edits`. The queue test fails when a mode switch does not start the queue.
[DispatchModeLimit.test.ts](../../apps/server/src/orchestration-v2/DispatchModeLimit.test.ts) · [RuntimePolicy.test.ts](../../apps/server/src/orchestration-v2/RuntimePolicy.test.ts) · [ClaudeAdapterV2.test.ts](../../apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.test.ts) · [AgentSessionImporter.test.ts](../../apps/server/src/project/AgentSessionImporter.test.ts) · [ScheduledTaskService.test.ts](../../apps/server/src/scheduledTasks/ScheduledTaskService.test.ts)

### D5. Without remote clients nothing off the machine pairs, and without Connect the link ends at startup

A policy without `remote` makes the server bind only a loopback address. It refuses Tailscale Serve, LAN access, pairing links and peer links. The startup link still works.
At startup, the server revokes link-paired sessions, unused links and startup sessions from other machines.

With `connect` false, CloudLink unlinks at startup and refuses to link, mint and answer health requests. This also stops shared context sync and guest links.
The server refuses to install the connector with `managed_by_policy`. The CLI refuses `connect link`, `connect publish` and `up` with Connect.
`connect login` stays allowed, because `cocode update` uses that sign-in for the release feed. Connect also needs `remote`.

The port does not remove a Tailscale Serve route that someone made outside CoCode. The fork's Serve parser differs from upstream, so that cleanup needs its own change.

[criterion:POLICY-BIND-LOOPBACK] Without remote clients, the server binds only the loopback address it approved, or it does not start.

[criterion:POLICY-NO-REMOTE-PAIRING] Without remote clients, the server refuses pairing links and peer links, and it issues the startup link.

[criterion:POLICY-REVOKE-PAIRED] Startup revokes the paired sessions and links that the policy no longer allows, and it keeps the rest.

[criterion:POLICY-CONNECT-OFF] With Connect off, CloudLink unlinks at startup and refuses to link and to mint.

[criterion:POLICY-CLI-CONNECT-LINK] With Connect off, `cocode connect link` stops before it signs in or links.

#### Formal claim

`PolicyBoot` clears `policyLinked` and `policySessions` when `policyConnectAllowed` is false. `PolicyLink` and `PolicyMint` need `policyConnectAllowed`.
`PolicyConnectOff` holds in each reachable state.

#### Category composition

`unlink` and `revoke` map the stored link and sessions to the ones that the policy allows. They are idempotent, so a second start changes nothing.
`refuse` guards `link` and `mint`. It maps them to a refusal and does not change the stored state.

#### Implementation correspondence

`checkServerReachability` is in [managedLimits.ts](../../apps/server/src/policy/managedLimits.ts), and the HTTP server layer in [server.ts](../../apps/server/src/server.ts) binds its result.
`revokePairedClientsThePolicyDisallows` and the guarded `createPairingLink` are in [EnvironmentAuth.ts](../../apps/server/src/auth/EnvironmentAuth.ts).
The refused CloudLink service is in [CloudLink.ts](../../apps/server/src/cloud/CloudLink.ts), and `requireConnectAllowed` is in [connect.ts](../../apps/server/src/cli/connect.ts).

#### Verification

The tests bind hosts, issue links, restart the auth service under two policies, and start CloudLink and the CLI with Connect off.
[managedLimits.test.ts](../../apps/server/src/policy/managedLimits.test.ts) · [EnvironmentAuthAdmin.test.ts](../../apps/server/src/auth/EnvironmentAuthAdmin.test.ts) · [CloudLink.test.ts](../../apps/server/src/cloud/CloudLink.test.ts) · [connect.test.ts](../../apps/server/src/cli/connect.test.ts)

### D6. Webhook tasks, the preview tunnel and updates stop when the policy turns them off

With `webhookTasks` false, webhook tasks stay stored and show `blockedByPolicy`. The scheduler refuses to enable them.
The hook route answers 403 `blocked_by_policy` and records no delivery.
With `previewTunnel` false, the tunnel fails closed even when its setting is on. With `updates.mode` off, the server and `cocode update` refuse to update.

[criterion:POLICY-WEBHOOK-BLOCKED] With webhook tasks off, a webhook task cannot be enabled, and a hook request runs nothing.

[criterion:POLICY-PREVIEW-TUNNEL-CLOSED] `allowsPreviewTunnel` is false when the policy turns the tunnel off and the setting is on.

[criterion:POLICY-PREVIEW-TUNNEL-SERVER] The tunnel route answers 403 when the policy turns the tunnel off.

[criterion:POLICY-UPDATES-OFF] With updates off, a remote update fails with "Example Corp manages CoCode updates." and does no work.

#### Formal claim

The model leaves these limits out. Each limit is a fixed refusal in front of one operation, with no state that the model must track.

#### Category composition

`refuse` maps a trigger, a tunnel request or an update request to a refusal when the limit is off. Otherwise it maps the request to itself.

#### Implementation correspondence

`webhookPolicyBlock` is in [ScheduledTaskService.ts](../../apps/server/src/scheduledTasks/ScheduledTaskService.ts).
`allowsPreviewTunnel` is in [managedPolicy.ts](../../packages/contracts/src/managedPolicy.ts), and [PreviewTunnel.ts](../../apps/server/src/preview/PreviewTunnel.ts) passes it the summary.
`managedUpdateRefusal` is in [managedUpdates.ts](../../apps/server/src/policy/managedUpdates.ts).

#### Verification

The tests save, enable and trigger a webhook task, open a tunnel and request an update under each limit.
[ScheduledTaskService.webhook.test.ts](../../apps/server/src/scheduledTasks/ScheduledTaskService.webhook.test.ts) · [managedPolicy.test.ts](../../packages/contracts/src/managedPolicy.test.ts) · [PreviewTunnel.test.ts](../../apps/server/src/preview/PreviewTunnel.test.ts) · [selfUpdate.test.ts](../../apps/server/src/cloud/selfUpdate.test.ts)

### D7. `cocode policy show` and `check` let an administrator test a policy, and CoCode ships no profile generator

`cocode policy check <file>` validates a draft and exits with code 77 on a policy that the server cannot enforce.
`cocode policy show` prints the installed policy, its locks and its limits. It also tells if the running server loaded that policy.
The server writes a fingerprint of the policy that it loaded to its runtime state for this.
CoCode does not ship the upstream profile generator. Administrators write the profile in their MDM tool.

[criterion:POLICY-CLI] `cocode policy check` refuses a bad file with exit code 77, and `cocode policy show` prints the locks and limits.

#### Formal claim

The model leaves the CLI out. The CLI reads the same sources and runs the same `decide` as the server, so it reports what startup does.

#### Category composition

`fingerprint` maps a decided policy to its source, organization and the first 12 hex digits of the SHA-256 of its JSON.
Equal documents give equal fingerprints, so `show` compares the installed policy with the one the running server loaded.

#### Implementation correspondence

The commands are in [policy.ts](../../apps/server/src/cli/policy.ts). `loadedPolicy` is in [ManagedPolicy.ts](../../apps/server/src/policy/ManagedPolicy.ts).
The runtime state field is `managedPolicy` in [serverRuntimeState.ts](../../packages/shared/src/serverRuntimeState.ts).

#### Verification

The CLI test runs `check` on a file with `limits.telemetry` and `show` with a dev policy path. It also compares fingerprints from four running servers.
[policy.test.ts](../../apps/server/src/cli/policy.test.ts)
