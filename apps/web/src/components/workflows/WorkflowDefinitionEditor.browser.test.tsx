import { AsyncResult, Atom } from "effect/reactivity";
import { EnvironmentId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type { ReactNode } from "react";
import { render } from "../../../test/render";
import WorkflowDefinitionEditor from "./WorkflowDefinitionEditor";

const fixture = vi.hoisted(() => ({
  revision: 1,
  source: "A",
  problems: Array<{ message: string }>(),
}));
const canSave = Atom.make(true);
vi.mock("../../hooks/useTheme", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    workflowDefinition: () => ({}),
    saveWorkflowDefinition: { permissionAtom: () => canSave },
    deleteWorkflowDefinition: {},
  },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: {
      directory: "defs",
      single: true,
      files: [{ name: "demo.ts", source: fixture.source, problems: fixture.problems }],
      problems: [],
      revision: fixture.revision,
    },
    error: null,
  }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async () => AsyncResult.success({ changed: true, problems: [] }),
}));
vi.mock("../DiffWorkerPoolProvider", () => ({
  DiffWorkerPoolProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../files/useEditableAfterHighlight", () => ({
  useEditableAfterHighlight: () => ({ ready: true }),
}));
vi.mock("@pierre/diffs/react", () => ({
  EditProvider: ({ children }: { children: ReactNode }) => children,
  Virtualizer: ({ children }: { children: ReactNode }) => children,
  File: ({
    file,
    onEditChange,
  }: {
    file: { contents: string };
    onEditChange: (e: { file: { contents: string } }) => void;
  }) => (
    <textarea
      defaultValue={file.contents}
      onChange={(e) => onEditChange({ file: { contents: e.target.value } })}
    />
  ),
}));

function setup() {
  fixture.revision = 1;
  fixture.source = "A";
  fixture.problems = [];
  const actions = document.createElement("div");
  document.body.append(actions);
  return {
    actions,
    [Symbol.dispose]() {
      actions.remove();
    },
  };
}

it.each([
  { control: "[control:sync-fix-52409]", change: "file error" },
  { control: "[control:sync-fix-52409-adopt]", change: "new file contents" },
])("$control clears the previous save status after $change", async ({ change }) => {
  using host = setup();
  const editor = () => (
    <WorkflowDefinitionEditor
      environmentId={EnvironmentId.make("local")}
      file="demo.ts"
      away={null}
      onOpen={() => {}}
      actions={host.actions}
    />
  );
  await using screen = await render(editor());
  await userEvent.fill(screen.getByRole("textbox"), "B");
  await userEvent.click(page.getByRole("button", { name: "Save" }));
  const badge = () => host.actions.querySelector("[role=status]")?.textContent;
  await vi.waitFor(() => expect(badge()).toBe("Saved and running"));
  fixture.source = "B";
  fixture.revision++;
  await screen.rerender(editor());
  expect(badge()).toBe("Saved and running");
  if (change === "new file contents") fixture.source = "C";
  else fixture.problems = [{ message: "Missing import" }];
  fixture.revision++;
  await screen.rerender(editor());
  if (change === "file error")
    await expect.element(screen.getByRole("listitem")).toHaveTextContent("Missing import");
  expect(badge()).toBe("");
});
