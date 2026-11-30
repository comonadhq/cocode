# Architecture decisions

| Record                                                                                    | Decision                                                                                    | Status   |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------- |
| [0001](./0001-questionnaire-identities-and-wording.md)                                    | Questionnaire identities stay separate from option wording                                  | Accepted |
| [0002](./0002-agent-skills-use-the-existing-tracker-and-domain-docs.md)                   | Agent skills use the existing tracker and domain documents                                  | Accepted |
| [0003](./0003-shared-context-uses-account-authority-through-the-relay.md)                 | Shared context uses account authority through the relay                                     | Accepted |
| [0004](./0004-upstream-integration-preserves-fork-contracts.md)                           | The upstream integration preserves fork contracts                                           | Accepted |
| [0005](./0005-release-uploads-exclude-api-tests.md)                                       | Release uploads exclude API tests                                                           | Accepted |
| [0006](./0006-relay-builds-its-http-app-once-per-isolate.md)                              | The relay builds its HTTP app once per isolate                                              | Accepted |
| [0007](./0007-the-shared-context-page-keeps-no-state-in-the-url.md)                       | The shared context page keeps no state in the URL                                           | Accepted |
| [0008](./0008-legacy-environment-credentials-take-the-account-of-their-only-live-link.md) | Legacy environment credentials take the account of their only live link                     | Accepted |
| [0009](./0009-nested-relay-queries-come-from-the-query-builder.md)                        | Nested relay queries come from the query builder                                            | Accepted |
| [0010](./0010-sheet-and-form-content-stays-reachable-on-ios.md)                           | Sheet and form content stays reachable on iOS                                               | Accepted |
| [0011](./0011-day-dream-uses-each-environments-text-generation-model.md)                  | Day dream uses each environment's text generation model                                     | Accepted |
| [0012](./0012-the-cli-executable-loads-undici-from-disk.md)                               | The CLI executable loads undici from disk                                                   | Accepted |
| [0013](./0013-shared-context-relay-calls-read-and-write-bounded-rows.md)                  | Shared context relay calls read and write bounded rows                                      | Accepted |
| [0014](./0014-idle-shared-context-sync-follows-change.md)                                 | Idle shared context sync follows change, and the relay records each machine's sync cursor   | Accepted |
| [0015](./0015-day-dream-works-through-recent-captures-in-bounded-passes.md)               | Day dream works through recent captures in bounded passes                                   | Accepted |
| [0016](./0016-cli-and-hosted-release-build-inputs.md)                                     | Release build inputs follow the artifact boundaries                                         | Accepted |
| [0017](./0017-event-log-prune-stops-at-the-capture-cursor.md)                             | The event log prune stops at the capture cursor                                             | Accepted |
| [0018](./0018-ci-runs-pinned-actions-and-a-pr-launch-check.md)                            | CI runs pinned actions and opens the desktop app before merge                               | Accepted |
| [0019](./0019-ios-preview-tunnel-rewrites-heads-only.md)                                  | The iOS preview tunnel rewrites heads only and keeps a secure stand-in                      | Accepted |
| [0020](./0020-connect-device-trust-lives-in-the-environment.md)                           | CoCode Connect device trust lives in the environment                                        | Accepted |
| [0021](./0021-the-server-reads-one-managed-policy-and-enforces-it-for-every-client.md)    | The server reads one managed policy and enforces it for every client                        | Accepted |
| [0022](./0022-shared-context-bounded-reads-and-quiet-heads.md)                            | Shared context relay reads stay bounded and quiet writes leave account heads fixed          | Accepted |
| [0023](./0023-shared-context-utf16-keyset-order.md)                                       | Shared context SQL keyset cursors match JavaScript UTF-16 order                             | Accepted |
| [0024](./0024-shared-context-summary-overview-and-suppression-pages.md)                   | Shared context overview summary mode caps suppressions and run details for capable clients  | Accepted |
| [0025](./0025-shared-context-direct-controls-and-thread-capture.md)                       | Shared context adds direct controls, per-thread capture exclusion and three in-memory views | Accepted |
