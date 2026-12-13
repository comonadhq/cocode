import {
  EnvironmentId,
  ThreadId,
  SourceControlProviderKind,
  type VcsStatusResult,
} from "@cocode/contracts";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { GitActionsControl, PublishRepositoryDialog } from "./GitActionsControl";

const publish = vi.hoisted(() => ({ run: vi.fn() }));
const commit = vi.hoisted(() => ({
  status: undefined as VcsStatusResult | undefined,
  run: vi.fn(),
}));

vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    data: {
      ...commit.status,
      sources: [],
      versionControlSystems: [],
      sourceControlProviders: [
        {
          kind: SourceControlProviderKind.make("github"),
          label: "GitHub",
          status: "available",
          version: Option.none(),
          installHint: "Install gh",
          detail: Option.none(),
          auth: {
            status: "authenticated",
            account: Option.none(),
            host: Option.none(),
            detail: Option.none(),
          },
        },
      ],
    },
  }),
}));

vi.mock("~/state/sourceControlActions", () => ({
  useGitStackedAction: () => ({ run: commit.run }),
  useSourceControlActionRunning: vi.fn(),
  useVcsInitAction: vi.fn(),
  useVcsPullAction: vi.fn(),
  useSourceControlPublishRepositoryAction: () => ({
    isAllowed: true,
    isPending: false,
    run: publish.run,
  }),
}));

vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => async () => {} }));

function setup() {
  commit.status = undefined;
  publish.run.mockReset();
  publish.run.mockReturnValue(new Promise(() => {}));
}

it("keeps composition Enter in the repository path from publishing", async () => {
  setup();
  await using _screen = await render(
    <PublishRepositoryDialog
      open
      onOpenChange={() => {}}
      environmentId={null}
      threadRef={null}
      gitCwd="/repo"
      offeredProviders={undefined}
    />,
  );
  const next = page.getByRole("button", { name: "Next" });
  await expect.element(next).toBeEnabled();
  const nextButton = next.element();
  if (!(nextButton instanceof HTMLButtonElement)) throw new Error("Expected the Next button.");
  nextButton.focus();
  await userEvent.keyboard("{Enter}");
  const path = page.getByRole("textbox", { name: "Repository" });
  await path.fill("octo/repo");

  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      ...nativeEvent,
      bubbles: true,
      cancelable: true,
    });
    await act(() => path.element().dispatchEvent(event));
    expect(publish.run).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  }

  await userEvent.keyboard("{Enter}");
  expect(publish.run).toHaveBeenCalledOnce();
});

it("[control:sync-fix-51463] describes only the included file's change counts", async () => {
  setup();
  const changes = { insertions: 84, deletions: 2 };
  commit.status = {
    isRepo: true,
    hasPrimaryRemote: false,
    isDefaultRef: false,
    refName: "feature",
    hasWorkingTreeChanges: true,
    workingTree: { rootPath: "/repo", files: [{ path: "readme.md", ...changes }], ...changes },
    hasUpstream: false,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
  };
  await using _screen = await render(
    <GitActionsControl
      target={{ cwd: "/repo", name: "repo", key: "repo" }}
      threadRef={{ environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("test") }}
      showChanges={false}
    />,
  );
  await page.getByRole("button", { name: "Git action options" }).click();
  await page.getByRole("menuitem", { name: "Commit", exact: true }).click();
  const file = page.getByRole("button", { name: "Open readme.md in editor" });
  await expect.element(file).toHaveAccessibleDescription("84 additions, 2 deletions");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("checkbox", { name: "Include readme.md" }).click();
  await expect.element(file).not.toHaveAttribute("aria-description");
});
