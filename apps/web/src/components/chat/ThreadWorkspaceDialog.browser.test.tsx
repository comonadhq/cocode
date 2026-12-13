import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { ThreadWorkspaceDialogHost } from "./ThreadWorkspaceDialog";

const { close, move } = vi.hoisted(() => ({ close: vi.fn(), move: vi.fn() }));
vi.mock("../../state/threadWorkspace", async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    threadWorkspaceDialogAtom: Atom.make({
      id: 1,
      thread: { environmentId: "local", threadId: "thread" },
      mode: "project",
      projectId: "alpha",
    }),
    canMoveThreadWorkspaceAtom: () => allowed,
    closeThreadWorkspaceDialog: close,
  };
});
vi.mock("../../state/entities", () => {
  const project = (id: string, title: string, workspaceRoot = "/work/" + id) => ({
    id,
    title,
    workspaceRoot,
    environmentId: "local",
  });
  const current = project("current", "Current");
  const projects = [
    current,
    project("alpha", "Café", "/work/Re\u0301sume\u0301"),
    project("beta", "Project beta", "/work/second"),
    project("kana", "が"),
    { ...project("remote", "Remote"), environmentId: "other" },
    { ...project("archived", "Archived"), archivedAt: "2026-01-01" },
    { ...project("scratch", "Scratch"), isScratch: true },
    ...Array.from({ length: 30 }, (_, i) => project(String(i), "Project " + i)),
  ];
  return {
    useProjects: () => projects,
    useProject: () => current,
    useThreadShell: () => ({ projectId: "current", worktreePath: null }),
  };
});
vi.mock("../../state/projects", () => ({ projectEnvironment: { moveThreadWorkspace: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => move }));

function setup() {
  close.mockReset();
  move.mockReset().mockResolvedValue({ _tag: "Success" });
  return page.getByRole("searchbox", { name: "Search projects" });
}

it("[control:sync-fix-50363] filters eligible destinations without submitting a hidden choice", async () => {
  const query = setup();
  await using _screen = await render(<ThreadWorkspaceDialogHost />);
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  const submit = page.getByRole("button", { name: "Move thread" });
  const cafe = page.getByRole("radio", { name: /Café/ });
  await expect.element(cafe).toBeChecked();
  expect(page.getByRole("radio").elements()).toHaveLength(34);
  expect(query.query()).not.toBeNull();
  await expect.element(query).toHaveFocus();
  expect(dialog.element().clientHeight).toBeLessThanOrEqual(Math.ceil(window.innerHeight * 0.8));
  await userEvent.fill(query, " SECOND ");
  await expect.element(page.getByRole("radio", { name: /Project beta/ })).toBeVisible();
  expect(page.getByRole("radio").elements()).toHaveLength(1);
  await expect.element(submit).toBeDisabled();
  await userEvent.clear(query);
  await expect.element(cafe).toBeChecked();
  const scratch = page.getByRole("radio", { name: "No project" });
  await userEvent.click(scratch);
  await userEvent.fill(query, "missing");
  await expect.element(page.getByRole("status")).toHaveTextContent("No matching projects.");
  await expect.element(submit).toBeDisabled();
  await userEvent.fill(query, "beta");
  await expect.element(submit).toBeDisabled();
  await userEvent.click(page.getByRole("radio", { name: /Project beta/ }));
  await userEvent.click(submit);
  expect(move.mock.calls).toEqual([
    [
      {
        environmentId: "local",
        input: { threadId: "thread", target: { type: "project", projectId: "beta" } },
      },
    ],
  ]);
});

it("[control:sync-fix-50393] matches composed and decomposed accents in project names and roots", async () => {
  const query = setup();
  await using _screen = await render(<ThreadWorkspaceDialogHost />);
  const cafe = page.getByRole("radio", { name: /Café/ });
  await expect.element(cafe).toBeChecked();
  await userEvent.fill(query, "Cafe\u0301");
  expect(cafe.query()).not.toBeNull();
  await userEvent.fill(query, "RÉSUMÉ");
  await expect.element(cafe).toBeChecked();
  expect(page.getByRole("radio").elements()).toHaveLength(1);
});

it("[control:sync-fix-51088] ignores Latin accents in both search directions and keeps kana distinct", async () => {
  const query = setup();
  await using _screen = await render(<ThreadWorkspaceDialogHost />);
  const cafe = page.getByRole("radio", { name: /Café/ });
  await expect.element(cafe).toBeChecked();
  await userEvent.fill(query, "cafe");
  expect(cafe.query()).not.toBeNull();
  await userEvent.fill(query, "resume");
  await expect.element(cafe).toBeChecked();
  await userEvent.fill(query, "béta");
  await expect.element(page.getByRole("radio", { name: /Project beta/ })).toBeVisible();
  await userEvent.fill(query, "が");
  await expect.element(page.getByRole("radio", { name: /が/ })).toBeVisible();
  await userEvent.fill(query, "か");
  await expect.element(page.getByRole("status")).toHaveTextContent("No matching projects.");
});

it("[control:sync-fix-52815] clears a search before closing and leaves composition undisturbed", async () => {
  const query = setup();
  await using _screen = await render(<ThreadWorkspaceDialogHost />);
  await expect.element(query).toHaveFocus();
  const escape = async (options: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      ...options,
    });
    await act(() => {
      query.element().dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  await userEvent.fill(query, "beta");
  await userEvent.keyboard("{Escape}");
  expect(close).not.toHaveBeenCalled();
  await expect.element(query).toHaveValue("");
  await expect.element(query).toHaveFocus();
  expect(await escape({ repeat: true })).toBe(true);
  expect(close).not.toHaveBeenCalled();
  await userEvent.fill(query, "beta");
  expect(await escape({ isComposing: true })).toBe(false);
  expect(await escape({ keyCode: 229 })).toBe(false);
  await expect.element(query).toHaveValue("beta");
  expect(close).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  expect(close).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  expect(close).toHaveBeenCalledTimes(1);
});
