import { EnvironmentId, type WorkflowRun } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../../test/render";
import { WorkflowRunFeed } from "./WorkflowRunFeed";

vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null, error: null }) }));
vi.mock("../ChatMarkdown", () => ({ default: () => null }));

it("[control:sync-fix-53730] rounds a paused run countdown to a whole second without showing zero early", async () => {
  using _clock = fakeTimers();
  const at = "2026-09-01T12:00:00.000Z";
  vi.setSystemTime(new Date(at));
  const feed = (resumesAt: string | null) => {
    const run: WorkflowRun = {
      runId: "a",
      workflow: "triage",
      version: 1,
      title: "Triage",
      status: "paused",
      detail: null,
      result: null,
      pauses: 1,
      retired: false,
      resumesAt,
      parentRunId: null,
      parentStep: null,
      startedAt: at,
      updatedAt: at,
      endedAt: null,
    };
    return (
      <WorkflowRunFeed
        environmentId={EnvironmentId.make("laptop")}
        node={{ run, children: [], questions: [] }}
        parent={null}
        shownTab={null}
        onSelect={() => {}}
        onOpenThread={() => {}}
        onOpenReference={() => {}}
      />
    );
  };
  await using screen = await render(feed("2026-09-01T12:00:02.700Z"));
  expect(screen.container.textContent).toContain("tries again by itself in 3s");
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.container.textContent).toContain("tries again by itself in 2s");
  await screen.rerender(feed("2026-09-01T12:00:01.050Z"));
  expect(screen.container.textContent).toContain("tries again by itself in 1s");
  await screen.rerender(feed(at));
  expect(screen.container.textContent).toContain("about to try again by itself");
  await screen.rerender(feed(null));
  expect(screen.container.textContent).toContain("waits for you to resume it");
});
