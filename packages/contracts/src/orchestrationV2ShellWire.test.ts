import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { ProjectId, RunId, ThreadId } from "./baseSchemas.ts";
import { OrchestrationProjectShell } from "./orchestrationProject.ts";
import {
  OrchestrationV2ArchivedShellSnapshot,
  OrchestrationV2OlderSettledThreadsPage,
  OrchestrationV2ShellHttpSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadFamily,
  OrchestrationV2ThreadShell,
} from "./orchestrationV2.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const encodeHttp = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ShellHttpSnapshot));
const decodeHttp = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ShellHttpSnapshot));
const encodeStreamItem = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ShellStreamItem));
const decodeStreamItem = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2ShellStreamItem),
);
const encodeArchived = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ArchivedShellSnapshot));
const decodeArchived = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2ArchivedShellSnapshot),
);
const encodeFamily = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadFamily));
const decodeFamily = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ThreadFamily));
const encodeOlderPage = Schema.encodeSync(
  Schema.toCodecJson(OrchestrationV2OlderSettledThreadsPage),
);
const decodeOlderPage = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2OlderSettledThreadsPage),
);
const t0 = DateTime.makeUnsafe("2026-10-01T00:00:00.000Z");
const t1 = DateTime.makeUnsafe("2026-10-02T12:30:00.000Z");
const projectA = ProjectId.make("project:alpha-workspace");
const projectB = ProjectId.make("project:beta-workspace");
const codexInstance = ProviderInstanceId.make("codex-default-instance");
const claudeInstance = ProviderInstanceId.make("claudeAgent-default-instance");

function makeProjectShell(
  id: ProjectId,
  overrides: Partial<OrchestrationProjectShell> = {},
): OrchestrationProjectShell {
  return {
    id,
    title: "Project",
    workspaceRoot: "/Users/dev/workspaces/monorepo-project",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeFullThreadShell(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const threadId = ThreadId.make(id);
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: projectA,
    title: `Thread ${id}`,
    providerInstanceId: codexInstance,
    modelSelection: { instanceId: codexInstance, model: "gpt-5.4-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestRunStopRequested: false,
    latestRunBackgroundWake: false,
    activeRunId: null,
    activityRunStartedAt: null,
    activityRunStatus: null,
    blockedOnThreadWait: false,
    status: "idle",
    lastError: null,
    lastErrorClass: null,
    lastErrorCode: null,
    usageLimitResetAt: null,
    pendingRuntimeRequest: null,
    pendingGuestMessageCount: 0,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    latestUserAuthoredMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: t0,
    updatedAt: t0,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    limitRecovery: null,
    pinnedAt: null,
    autoSettleDisabledAt: null,
    pinOrderKey: null,
    lastVisitedAt: null,
    opens: null,
    titleRegeneration: null,
    lastTitleRegeneration: null,
    deletedAt: null,
    ...overrides,
  };
}

describe("compact shell wire codec", () => {
  it("[control:sync-fix-48467] compacts 27 shell rows without changing the decoded snapshot", () => {
    const parentId = ThreadId.make("thread:root-active");
    const richSubagent = makeFullThreadShell("thread:subagent-rich", {
      projectId: projectB,
      createdBy: "agent",
      creationSource: "mcp",
      providerInstanceId: claudeInstance,
      modelSelection: { instanceId: codexInstance, model: "gpt-5.4-codex" },
      runtimeMode: "approval-required",
      interactionMode: "plan",
      branch: "feature/compact-shell",
      worktreePath: "/Users/dev/worktrees/compact-shell",
      pullRequests: [
        {
          host: "github.com",
          repository: "pingdotgg/cocode",
          number: 42,
          url: "https://github.com/pingdotgg/cocode/pull/42",
          source: "agent",
          linkedAt: "2026-10-02T00:00:00.000Z",
          snapshot: null,
          stack: null,
        },
      ],
      lineage: {
        parentThreadId: parentId,
        relationshipToParent: "subagent",
        rootThreadId: parentId,
      },
      latestRunId: RunId.make("run:latest-1"),
      activeRunId: RunId.make("run:latest-1"),
      status: "running",
      activityRunStatus: "running",
      activityRunStartedAt: t1,
      latestRunStopRequested: true,
      blockedOnThreadWait: true,
      pendingGuestMessageCount: 2,
      hasActionableProposedPlan: true,
      providerInstanceHistory: [codexInstance, claudeInstance],
      itemCount: 12,
      visibleItemCount: 18,
      updatedAt: t1,
      pinnedAt: t1,
      lastVisitedAt: t1,
    });
    const settledThreads = Array.from({ length: 25 }, (_, index) => {
      const settledAt = DateTime.makeUnsafe(DateTime.toEpochMillis(t0) + (index + 1) * 60_000);
      return makeFullThreadShell(`thread:settled-${String(index).padStart(2, "0")}`, {
        status: "completed",
        itemCount: 8,
        visibleItemCount: 8,
        settledOverride: "settled",
        settledAt,
        updatedAt: settledAt,
      });
    });
    const snapshot: OrchestrationV2ShellHttpSnapshot = {
      schemaVersion: 1,
      snapshotSequence: 420,
      projects: [
        makeProjectShell(projectA),
        makeProjectShell(projectB, {
          title: "Beta",
          workspaceRoot: "/Users/dev/workspaces/beta-project",
          defaultModelSelection: { instanceId: codexInstance, model: "gpt-5.4-codex" },
          updatedAt: "2026-10-02T00:00:00.000Z",
        }),
      ],
      threads: [makeFullThreadShell(parentId), richSubagent, ...settledThreads],
      archivedThreads: [],
      olderSettled: {
        before: "2026-10-01T00:01:00.000Z",
        asOfSequence: 420,
        counts: [{ projectId: projectA, count: 80 }],
      },
      projectIdentities: "digest-abc",
    };

    const plainJson = JSON.stringify(encodeHttp(snapshot));
    const compactWire = JSON.parse(
      JSON.stringify(encodeHttp({ ...snapshot, compactShell: true, idTable: true })),
    );
    const compactJson = JSON.stringify(compactWire);

    expect(compactWire.compactShell).toBe(true);
    expect(Array.isArray(compactWire.ids)).toBe(true);
    expect(compactWire.archivedThreads).toBeUndefined();
    expect(compactJson.length).toBeLessThanOrEqual(plainJson.length * 0.35);

    const decoded = decodeHttp(compactWire);
    expect(decoded).toEqual(snapshot);
    expect(decodeHttp(compactWire)).toEqual(snapshot);

    const plainParsed: unknown = JSON.parse(plainJson);
    expect(plainParsed).not.toHaveProperty("compactShell");
    expect(plainParsed).not.toHaveProperty("ids");
    expect(decodeHttp(plainParsed)).toEqual(snapshot);
  });

  it("[control:sync-fix-48467-archive] preserves archives, families and older pages", () => {
    const thread = makeFullThreadShell("thread:other");
    const archived = {
      schemaVersion: 1,
      snapshotSequence: 9,
      projects: [makeProjectShell(projectA)],
      threads: [thread],
    };
    expect(
      decodeArchived(
        JSON.parse(
          JSON.stringify(encodeArchived({ ...archived, compactShell: true, idTable: true })),
        ),
      ),
    ).toEqual(archived);
    const emptyArchived = { schemaVersion: 1, snapshotSequence: 9, projects: [], threads: [] };
    const emptyArchivedWire = JSON.parse(
      JSON.stringify(encodeArchived({ ...emptyArchived, compactShell: true, idTable: true })),
    );
    expect(emptyArchivedWire.projects).toBeUndefined();
    expect(emptyArchivedWire.threads).toBeUndefined();
    expect(decodeArchived(emptyArchivedWire)).toEqual(emptyArchived);

    const family = { snapshotSequence: 9, threads: [thread, makeFullThreadShell("thread:child")] };
    expect(
      decodeFamily(
        JSON.parse(JSON.stringify(encodeFamily({ ...family, compactShell: true, idTable: true }))),
      ),
    ).toEqual(family);
    const emptyFamily = { snapshotSequence: 9, threads: [] };
    expect(
      decodeFamily(
        JSON.parse(JSON.stringify(encodeFamily({ ...emptyFamily, compactShell: true }))),
      ),
    ).toEqual(emptyFamily);

    const olderPage = {
      snapshotSequence: 9,
      threads: [thread],
      counts: [{ projectId: projectA, count: 3 }],
    };
    expect(
      decodeOlderPage(
        JSON.parse(
          JSON.stringify(encodeOlderPage({ ...olderPage, compactShell: true, idTable: true })),
        ),
      ),
    ).toEqual(olderPage);
    const emptyOlderPage = { snapshotSequence: 9, threads: [], counts: [] };
    expect(
      decodeOlderPage(
        JSON.parse(JSON.stringify(encodeOlderPage({ ...emptyOlderPage, compactShell: true }))),
      ),
    ).toEqual(emptyOlderPage);
  });

  it("[control:sync-fix-48467-stream] preserves missing optional fields and explicit zero", () => {
    const {
      latestRunStopRequested: _stop,
      latestRunRequestedAt: _requested,
      ...shell
    } = makeFullThreadShell("stream");
    for (const thread of [
      shell,
      {
        ...shell,
        runningSubagentCount: 0,
        guestShareExpiresAt: null,
        activeOrderAt: t1,
        group: null,
      },
    ]) {
      const item: OrchestrationV2ShellStreamItem = {
        kind: "thread.updated",
        sequence: 5,
        location: "active",
        thread,
      };
      const wire = encodeStreamItem({ ...item, compactShell: true });
      expect(wire).toMatchObject({ compactShell: true });
      expect(decodeStreamItem(JSON.parse(JSON.stringify(wire)))).toEqual(item);
    }
    const patch = {
      kind: "thread.patched",
      sequence: 6,
      location: "active",
      threadId: shell.id,
      patch: { title: "new" },
    };
    expect(decodeStreamItem(patch)).toEqual(patch);
    expect(() =>
      decodeHttp({
        compactShell: true,
        ids: ["only"],
        schemaVersion: 1,
        snapshotSequence: 6,
        threads: [{ id: 5 }],
      }),
    ).toThrow();
  });
});
