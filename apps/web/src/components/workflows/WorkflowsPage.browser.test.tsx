import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { WorkflowsPage } from "./WorkflowsPage";

const state = vi.hoisted(() => ({
  show: vi.fn(async (_items: ReadonlyArray<{ id: string }>) => "open"),
  open: vi.fn(async (_target: unknown) => ({ _tag: "Success" })),
}));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useSearch: () => ({ file: "nightly.ts" }),
}));
vi.mock("./WorkflowDefinitionEditor", () => ({
  default: () => (
    <div role="region" aria-label="Definition editor">
      nightly.ts
    </div>
  ),
}));
vi.mock("./WorkflowInbox", () => ({ WorkflowInbox: () => null }));
vi.mock("./useWorkflowEnvironmentIds", () => ({
  useWorkflowEnvironmentIds: () => ["host"],
  useWorkflowsStarting: () => false,
}));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => "host",
  useConnectedEnvironmentIds: () => ["host"],
  useEnvironments: () => ({ environments: [{ environmentId: "host", label: "Host" }] }),
}));
vi.mock("../ui/sidebar", () => ({ useSidebar: () => ({ open: false }), SidebarInset: "main" }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { directory: "/tasks" } }),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../editorMenuIcons", () => ({ useEditorMenuIcons: () => new Map() }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.open }));
vi.mock("../../remoteOpen", () => ({
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }),
  useRemoteCapableEditors: () => [],
}));
vi.mock("../../localApi", () => ({ readLocalApi: () => ({ contextMenu: { show: state.show } }) }));
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const config = Atom.make({
    availableEditors: ["cursor", "file-manager"],
    shellRevealInFileManager: true,
    shellRevealInFileManagerKind: "xdg-open",
  });
  return { serverEnvironment: { configValueAtom: () => config, workflowDefinition: () => null } };
});

function setup() {
  state.show.mockReset();
  state.open.mockReset();
}

it("[control:sync-fix-51940] opens the definition in the editor on its own host", async () => {
  setup();
  state.show.mockResolvedValueOnce("editor:cursor");
  await using screen = await render(<WorkflowsPage />);
  await expect.element(screen.getByRole("region", { name: "Definition editor" })).toBeVisible();
  await screen.getByRole("heading", { name: "nightly.ts" }).click({ button: "right" });
  expect(state.show.mock.calls[0]?.[0].map((item) => item.id)).toEqual([
    "copy-path",
    "open",
    "reveal-in-folder",
    "open-with",
  ]);
  expect(state.open).toHaveBeenCalledExactlyOnceWith({
    environmentId: "host",
    input: { cwd: "/tasks/nightly.ts", editor: "cursor", position: {} },
  });
});

it("[control:sync-fix-52360] copies the full definition path without the Clipboard API", async () => {
  setup();
  state.show.mockResolvedValueOnce("copy-path");
  await using screen = await render(<WorkflowsPage />);
  await expect.element(screen.getByRole("region", { name: "Definition editor" })).toBeVisible();
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  using _restore = {
    [Symbol.dispose]() {
      if (previous) Object.defineProperty(navigator, "clipboard", previous);
      else Reflect.deleteProperty(navigator, "clipboard");
    },
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  const copied: string[] = [];
  using _copy = vi.spyOn(document, "execCommand").mockImplementation((command) => {
    const field = document.activeElement;
    if (command !== "copy" || !(field instanceof HTMLTextAreaElement)) return false;
    copied.push(field.value.slice(field.selectionStart, field.selectionEnd));
    return true;
  });
  await screen.getByRole("heading", { name: "nightly.ts" }).click({ button: "right" });
  expect(copied).toEqual(["/tasks/nightly.ts"]);
  expect(state.open).not.toHaveBeenCalled();
});
