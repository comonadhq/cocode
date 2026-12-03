# 0035. Issue memory drafts across server, web, mobile, and MCP

Status: Accepted
Date: 2026-12-02

## Context

Users investigate bugs and architectural constraints inside tracked issues (GitHub, GitLab, Linear, and Jira) and want to capture durable facts into shared context without manually retyping each lesson or granting agents direct write access. Issue threads may contain leaked credentials, Jira Service Management internal notes, untrusted prompt-injection text, and linked CoCode threads from other projects.

## Decisions

### D5. Single read-only `IssueMemoryService.draft` boundary for RPC and MCP

`IssueMemoryService.draft` is the sole server extraction entry point, exposed via:

- WebSocket RPC `issues.memoryDrafts` guarded by `AuthOrchestrationOperateScope` on both server (`RpcAuthorization`) and client (`CLIENT_GUARDED_RPC_SCOPES`). [criterion:B02-ISSUE-DRAFT-BOUNDARY]
- MCP tool `draft_issue_memories` in `IssuesToolkit` annotated with `McpSchema.EnabledWhen = McpInvocationContext.hiddenFromOutsideClients` and wrapped in `McpToolAccess.readsAsCaller`, restricting execution to authenticated CoCode threads within the caller thread's project. [criterion:B02-ISSUE-DRAFT-MCP]

Extraction runs source authentication first (`IssueService.detail`) before reading comment pages, linked threads, or calling `TextGeneration.generateSharedContextProposals`. It bounds collection to at most 100 comments (with repeated-cursor termination) and 128 KiB UTF-8 masked text, filters linked threads strictly to `input.projectId`, masks credentials with `maskCredentials` before truncation and after generation, excludes Jira `comment.internal` notes unless `includeInternalNotes: true`, and performs zero relay writes. [criterion:B02-ISSUE-DRAFT-SERVER] [criterion:B02-ISSUE-DRAFT-FAILURE]

### D6. Client save-once coordinator, full issue identity, and edit recovery

Clients key single-flight `issues.memoryDrafts` requests and draft sessions by full `(environmentId, projectId, tracker, host, scope, key)` identity plus `includeInternalNotes` via `issueMemoryDraftKey` and `syncDraftContext`, dropping late replies after route or account switches. [criterion:B02-ISSUE-DRAFT-IDENTITY]

Web (`IssueDetailPanel`) and mobile (`IssueRouteScreen`) share `IssueMemoryDrafts` (`executeDraftSave`), saving user-confirmed drafts under user account authority as `correct-memory` items inside `batch-control` (falling back to individual `correct-memory` controls on legacy relays) with no new `SourceOrigin`. Unlinked projects default to save-once with an explicit opt-in project-link toggle; project relinks require re-confirmation before saving; partial batch rejections remove only applied items and retain user edits on remaining rows. [criterion:B02-ISSUE-DRAFT-UI] [criterion:B02-ISSUE-SAVE-RECOVERY]

## Consequences

- Agents extract drafts read-only with `draft_issue_memories` and submit chosen facts through `cocode_shared_context_propose`, keeping human approval authoritative (ADR 0003, ADR 0026).
- Reusing `TextGeneration.generateSharedContextProposals` avoids per-provider adapter drift while keeping extraction in an isolated temporary workspace.
- No URL state is added for draft review dialogs or sheets (ADR 0007).
