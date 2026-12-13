import { EnvironmentId, type WorkflowRun } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { WorkflowRunFeed } from "./WorkflowRunFeed";

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (request: unknown) => ({
    data:
      request ===
      serverEnvironment.workflowRun({
        environmentId: EnvironmentId.make("laptop"),
        input: { runId: "older" },
      })
        ? { run: { runId: "older", title: "Parent workflow" } }
        : null,
    error: null,
  }),
}));
vi.mock("../ChatMarkdown", () => ({ default: () => null }));

const at = "2026-09-01T12:00:00.000Z";

const feed = (
  resumesAt: string | null,
  parentRunId: string | null = null,
  onSelect: (id: string | null) => void = () => {},
) => {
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
    parentRunId,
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
      onSelect={onSelect}
      onOpenThread={() => {}}
      onOpenReference={() => {}}
    />
  );
};

it("[control:sync-fix-49903] selects a parent outside the list of recent runs", async () => {
  const select = vi.fn();
  await using screen = await render(feed(null, "older", select));
  const button = screen.getByRole("button", { name: "Part of Parent workflow" });
  expect(button.query()).not.toBeNull();
  await button.click();
  expect(select).toHaveBeenCalledExactlyOnceWith("older");
  await screen.rerender(feed(null, "unknown", select));
  expect(button.query()).toBeNull();
});

it("[control:sync-fix-53730] rounds a paused run countdown to a whole second without showing zero early", async () => {
  using _clock = fakeTimers();
  vi.setSystemTime(new Date(at));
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
