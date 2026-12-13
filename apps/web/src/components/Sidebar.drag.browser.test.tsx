import { isolatedComposerDrafts } from "../../test/isolatedComposerDrafts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { canMoveThreadWorkspaceAtom } from "~/state/threadWorkspace";
import { createMemoryHistory } from "@tanstack/react-router";
import { ProjectId, WS_METHODS } from "@cocode/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { makeThreadFixture } from "../test-fixtures";
import { SidebarSearchResultRow } from "./sidebar/SidebarThreadRow";

vi.mock(import("~/lib/storage"), (original) => isolatedComposerDrafts(original));
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const pointer = (type: string, x: number, y: number) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 2,
    pointerType: "pen",
    isPrimary: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: x,
    clientY: y,
  });

it("[control:sync-drop-53170] confirms project drops and keeps the title when dragging a collapsed Settled search result", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("folder-move", 1);
  const settled = { ...threadWithHistory("search-target", 1), settled: true } as const;
  const projectId = ProjectId.make("other");
  using _environment = installFakeEnvironment([thread, settled], {
    threadWorkspaceMoves: true,
    extraProjects: [{ id: projectId, title: "Destination" }],
  });
  const move = vi.fn(() => Effect.succeed({ projectId, cwd: "/workspace/Destination" }));
  using _rpc = answerRpc(WS_METHODS.threadsMoveWorkspace, move);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const movedRowPressDelayMs = 500;
  let nowMs = 0;
  using _clock = vi.spyOn(performance, "now").mockImplementation(() => nowMs);
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });
  const row = page.getByTestId("sidebar-row-card");
  const projects = page.getByLabelText("Projects", { exact: true });
  await expect.element(row).toBeVisible();
  await expect.element(projects).toBeVisible();
  using _release = {
    [Symbol.dispose]: () => document.dispatchEvent(pointer("pointercancel", 0, 0)),
  };
  const drop = async () => {
    await expect
      .element(row.getByRole("button", { name: "Pin thread", exact: true }))
      .toBeInTheDocument();
    await vi.waitFor(() => {
      expect(appAtomRegistry.get(canMoveThreadWorkspaceAtom(ENVIRONMENT_ID))).toBe(true);
      const from = row.element().getBoundingClientRect();
      expect(row.element().contains(document.elementFromPoint(from.x + 10, from.y + 10))).toBe(
        true,
      );
      const trigger = projects.element().getBoundingClientRect();
      const hit = document.elementFromPoint(
        trigger.x + trigger.width / 2,
        trigger.y + trigger.height / 2,
      );
      expect(projects.element().contains(hit)).toBe(true);
    });
    const from = row.element().getBoundingClientRect();
    const trigger = projects.element().getBoundingClientRect();
    const folder = page.getByText("Destination", { exact: true });
    await act(() => {
      nowMs += movedRowPressDelayMs;
      const press = pointer("pointerdown", from.x + 10, from.y + 10);
      expect(row.element().dispatchEvent(press)).toBe(true);
      flushSync(() => {
        document.dispatchEvent(
          pointer("pointermove", trigger.x + trigger.width / 2, trigger.y + trigger.height / 2),
        );
        document.dispatchEvent(
          new PointerEvent("pointermove", {
            pointerId: 1,
            pointerType: "mouse",
            buttons: 0,
            bubbles: true,
          }),
        );
      });
      expect(folder.element()).toBeVisible();
      flushSync(() => {
        document.dispatchEvent(
          pointer("pointermove", trigger.left - trigger.width, trigger.bottom - 5),
        );
      });
      expect(folder.query()?.textContent).toBe("Destination");
      const to = folder.element().getBoundingClientRect();
      document.dispatchEvent(pointer("pointermove", to.x + 5, to.y + 5));
      document.dispatchEvent(pointer("pointerup", to.x + 5, to.y + 5));
    });
    await expect.element(page.getByRole("radio", { name: /Destination/ })).toBeChecked();
  };
  await drop();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(move).not.toHaveBeenCalled();
  await drop();
  await page.getByRole("button", { name: "Move thread", exact: true }).click();
  await vi.waitFor(() =>
    expect(move).toHaveBeenCalledExactlyOnceWith({
      threadId: thread.id,
      target: { type: "project", projectId },
    }),
  );
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

  await userEvent.fill(page.getByRole("combobox", { name: "Search threads" }), "search-target");
  const result = page.getByRole("option", { name: /Thread search-target/ });
  await expect.element(result).toBeVisible();
  const bounds = result.element().getBoundingClientRect();
  await act(() => {
    result.element().dispatchEvent(pointer("pointerdown", bounds.x + 10, bounds.y + 10));
    document.dispatchEvent(pointer("pointermove", -100, 100));
  });
  await vi.waitFor(() => {
    expect(
      document.querySelector('body > div[aria-hidden="true"].pointer-events-none')?.textContent,
    ).toBe(settled.title);
  });
});

it("keeps focus in the search box when a click picks a search result", async () => {
  const onSelect = vi.fn();
  await using screen = await render(
    <>
      <input aria-label="Search threads" />
      <ul role="listbox">
        <SidebarSearchResultRow
          isSettled={false}
          thread={makeThreadFixture({ title: "Invoice export" })}
          project={null}
          projectDisplayName={null}
          environmentLabel={null}
          environmentMachine="server"
          providerEntryByInstanceId={new Map()}
          isHighlighted={false}
          isRouteActive={false}
          resultId="result-0"
          searchMatch={null}
          searchQuery="invoice"
          onHighlight={() => {}}
          onSelect={onSelect}
          onContextMenu={() => {}}
          onFileDropThreads={() => {}}
        />
      </ul>
    </>,
  );
  const search = screen.getByRole("textbox", { name: "Search threads" });
  await userEvent.click(search);
  await userEvent.click(screen.getByRole("option"));
  expect(onSelect).toHaveBeenCalledOnce();
  // A focused result would take focus from the search box, and its recovery scrolls the list.
  await expect.element(search).toHaveFocus();
});
