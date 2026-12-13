import { EnvironmentId, ProjectId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { DraftId } from "../composerDraftStore";
import { WorktreeRepositoriesControl } from "./WorktreeRepositoriesControl";

vi.mock("../hooks/useWorktreeRepositoryChoices", () => ({
  useWorktreeRepositoryChoices: () => ({
    choices: [
      { name: "Café", repositoryPath: "/work/app" },
      { name: "Docs", repositoryPath: "/work/résumé", relativePath: "re\u0301sume\u0301" },
      ...Array.from({ length: 7 }, (_, i) => ({
        name: `Folder ${i}`,
        repositoryPath: `/work/${i}`,
      })),
    ],
  }),
}));

it("[control:sync-fix-52027] filters repositories by names and relative paths without accents", async () => {
  const createdAt = "2026-03-01T00:00:00.000Z";
  await using screen = await render(
    <WorktreeRepositoriesControl
      project={{
        id: ProjectId.make("test"),
        environmentId: EnvironmentId.make("local"),
        title: "Workspace",
        workspaceRoot: "/work",
        repositoryIdentity: null,
        defaultModelSelection: null,
        createdAt,
        updatedAt: createdAt,
        scripts: [],
      }}
      draftTarget={DraftId.make("draft-filter")}
      offersBaseBranch={false}
    />,
  );
  await screen.getByRole("button", { name: /Repositories in the new worktree/ }).click();
  const filter = page.getByRole("textbox", { name: "Filter repositories" });
  const results = () =>
    page
      .getByRole("menuitemcheckbox")
      .elements()
      .map((item) => item.textContent);
  await vi.waitFor(() => expect(results()).toHaveLength(9));
  await userEvent.fill(filter, "cafe");
  await vi.waitFor(() => expect(results()).toEqual(["Café"]));
  await userEvent.fill(filter, "RESUME");
  await vi.waitFor(() => expect(results()).toEqual(["Docsre\u0301sume\u0301"]));
});
