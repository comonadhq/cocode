import { EnvironmentId } from "@cocode/contracts";
import { ServerIcon } from "lucide-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { PullRequestFiltersMenu } from "./PullRequestListFilters";

it("[control:sync-fix-53821] counts a selected server only while the choice is visible", async () => {
  const server = EnvironmentId.make("primary");
  const menu = (machines: string[]) => (
    <PullRequestFiltersMenu
      state="open"
      stateOptions={[]}
      onState={vi.fn()}
      involvement="all"
      involvementOptions={[]}
      onInvolvement={vi.fn()}
      filters={{}}
      onFilters={vi.fn()}
      optionScope={[]}
      host={undefined}
      hostOptions={[]}
      onHost={vi.fn()}
      server={server}
      serverOptions={["all", ...machines].map((value) => ({
        value,
        label: value,
        Icon: ServerIcon,
      }))}
      onServer={vi.fn()}
      projects={[]}
      projectId={undefined}
      projectEnvironmentId={undefined}
      unavailable={new Map()}
      onProject={vi.fn()}
    />
  );
  await using screen = await render(menu([server, "other"]));
  const button = screen.getByRole("button", { name: /Filters/ });
  await expect.element(button).toHaveTextContent("Filters1");
  await screen.rerender(menu([server]));
  await vi.waitFor(() => expect(button.element().textContent).toBe("Filters"));
});
