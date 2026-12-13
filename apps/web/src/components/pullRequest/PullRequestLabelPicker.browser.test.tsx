import { EnvironmentId, ProjectId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { PullRequestLabelPicker } from "./PullRequestLabelPicker";

const send = vi.hoisted(() => vi.fn());
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => send }));
vi.mock("~/state/pullRequests", () => ({
  pullRequestEnvironment: { labelCandidates: () => true, setLabels: {} },
}));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    data: {
      candidates: [
        { name: "ux", description: "Expérience", color: null, isApplied: true },
        { name: "bug", description: null, color: null, isApplied: false },
      ],
    },
  }),
}));

it("[control:sync-fix-51927-web] removes the applied label by its original name after a description search", async () => {
  send.mockReset().mockResolvedValue({ _tag: "Success" });
  const environmentId = EnvironmentId.make("host");
  const reference = { projectId: ProjectId.make("project"), repository: "test/repo", number: 1 };
  await using screen = await render(
    <PullRequestLabelPicker environmentId={environmentId} reference={reference} allowed />,
  );
  await userEvent.click(screen.getByLabelText("Change labels"));
  const item = page.getByRole("option", { name: /Expérience/ });
  await expect.element(item).toBeVisible();
  await userEvent.fill(page.getByPlaceholder("Search labels"), "experience");
  expect(item.query()).not.toBeNull();
  await userEvent.click(item);
  expect(send.mock.calls).toEqual([
    [{ environmentId, input: { ...reference, labels: ["ux"], applied: false } }],
  ]);
});
