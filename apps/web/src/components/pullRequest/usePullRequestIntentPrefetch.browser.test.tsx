import { EnvironmentId, ProjectId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => {
  const reads: Array<{ kind: "detail" | "activity"; key: string }> = [];
  return { reads };
});

vi.mock("~/state/pullRequests", async (original) => {
  const actual = await original<typeof import("~/state/pullRequests")>();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const reader = (kind: "detail" | "activity") => {
    const replies = Atom.family((key: string) =>
      Atom.make(() => {
        state.reads.push({ kind, key });
        return AsyncResult.success({ key });
      }).pipe(Atom.setIdleTTL(60_000)),
    );
    return (target: unknown) => replies(JSON.stringify(target));
  };
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      detail: reader("detail"),
      activity: reader("activity"),
    },
  };
});

import { act, fakeTimers, render } from "../../../test/render";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { usePullRequestIntentPrefetch } from "./usePullRequestIntentPrefetch";

const environmentId = EnvironmentId.make("environment");
const reference = {
  projectId: ProjectId.make("project"),
  repository: "owner/repo",
  number: 7,
  host: "github.com",
};
const row = { environmentId, ...reference, host: "GitHub.com" };

function Panel() {
  const detail = useEnvironmentQuery(
    pullRequestEnvironment.detail({ environmentId, input: { ...reference, allowStale: false } }),
  );
  const activity = useEnvironmentQuery(
    pullRequestEnvironment.activity({ environmentId, input: reference }),
  );
  return <output>{detail.data && activity.data ? "Review ready" : "Loading review"}</output>;
}

function Rows({ visible = true, open = false }: { visible?: boolean; open?: boolean }) {
  const prefetch = usePullRequestIntentPrefetch(() => visible);
  return (
    <>
      <button type="button" onClick={() => prefetch(row)}>
        Rest on target
      </button>
      {Array.from({ length: 20 }, (_, index) => (
        <button
          key={index}
          type="button"
          onPointerEnter={() => prefetch({ ...row, number: row.number + index + 1 })}
          onPointerLeave={() => prefetch(null)}
        >
          Scan row {index + 1}
        </button>
      ))}
      {open ? <Panel /> : null}
    </>
  );
}

it("reads detail and activity only for the row with sustained intent", async () => {
  state.reads.length = 0;
  await using screen = await render(<Rows />);
  using _timers = fakeTimers({ now: 0 });
  await act(() => {
    for (const element of screen.getByRole("button", { name: /Scan row/ }).elements()) {
      element.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
      element.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
    }
  });
  await act(() => vi.advanceTimersByTime(1_000));
  expect(state.reads).toEqual([]);

  await act(() =>
    screen
      .getByRole("button", { name: "Rest on target" })
      .element()
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  await act(() => vi.advanceTimersByTime(149));
  expect(state.reads).toEqual([]);
  await act(() => vi.advanceTimersByTime(1));
  const detailKey = { environmentId, input: { ...reference, allowStale: false } };
  const activityKey = { environmentId, input: reference };
  expect(state.reads).toEqual([
    { kind: "detail", key: JSON.stringify(detailKey) },
    { kind: "activity", key: JSON.stringify(activityKey) },
  ]);

  await screen.rerender(<Rows visible={false} open />);
  await expect.element(screen.getByText("Review ready")).toBeVisible();
  expect(state.reads).toHaveLength(2);
});
