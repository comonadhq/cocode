import { scopeThreadRef } from "@cocode/client-runtime/environment";
import {
  EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
  type WorktreeSetupSnapshot,
} from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { useWorktreeSetup } from "./useWorktreeSetup";

const query = vi.hoisted(() => vi.fn<() => { data: WorktreeSetupSnapshot | null | undefined }>());
vi.mock("../../state/query", () => ({ useEnvironmentQuery: query }));
vi.mock("../../state/threads", () => ({ threadEnvironment: {} }));
vi.mock("../../state/vcs", () => ({ vcsEnvironment: { worktreeSetup: () => null } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => undefined }));
vi.mock("../../terminalUiStateStore", () => ({ useTerminalUiStateStore: () => undefined }));

function Setup({ route, sent = false }: { route: ScopedThreadRef; sent?: boolean }) {
  const { worktreeSetup, blocksSend } = useWorktreeSetup({
    routeThreadRef: route,
    threadRef: route,
    ownerKey: route.threadId,
    activeThread: { id: route.threadId, worktreePath: "/worktree" },
    serverProjection: null,
    activityRun: null,
    localPreparing: false,
    sendQueuesBehindSetup: false,
    followUpSent: sent,
  });
  return (
    <div>
      {worktreeSetup?.phase ?? "none"} {blocksSend ? "blocked" : "ready"}
    </div>
  );
}

it("[control:sync-fix-52150] holds the cached setup on return until the follow-up hides it", async () => {
  const env = EnvironmentId.make("env");
  const first = scopeThreadRef(env, ThreadId.make("first"));
  const second = scopeThreadRef(env, ThreadId.make("second"));
  const done: WorktreeSetupSnapshot = {
    threadId: first.threadId,
    phase: "done",
    startedAt: "2026-01-01T00:00:00Z",
    endedAt: "2026-01-01T00:02:00Z",
    branch: "feature",
    baseRef: "main",
    worktreePath: "/worktree",
    setupScript: null,
    stages: [],
    error: null,
    sequence: 2,
  };
  query.mockReset().mockReturnValue({ data: done });
  await using screen = await render(<Setup route={first} />);
  await expect.element(screen.getByText("done ready")).toBeVisible();
  query.mockReturnValue({ data: undefined });
  await screen.rerender(<Setup route={second} />);
  await expect.element(screen.getByText("none ready")).toBeVisible();
  query.mockReturnValue({ data: done });
  await screen.rerender(<Setup route={first} />);
  await expect.element(screen.getByText("done ready")).toBeVisible();
  query.mockReturnValue({ data: null });
  await screen.rerender(<Setup route={first} />);
  await expect.element(screen.getByText("done ready")).toBeVisible();
  query.mockReturnValue({ data: { ...done, phase: "running", sequence: 1, endedAt: null } });
  await screen.rerender(<Setup route={first} />);
  await expect.element(screen.getByText("done ready")).toBeVisible();
  await screen.rerender(<Setup route={first} sent />);
  await expect.element(screen.getByText("none ready")).toBeVisible();
});
