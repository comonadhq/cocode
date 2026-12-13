import { EnvironmentId, ThreadId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { backgroundWorkNowItem } from "./ThreadActivityBanners";

it.each([
  ["other/widgets#3", "#2 and #3"],
  ["other/widgets#2", "acme/widgets#2 and other/widgets#2"],
])(
  "[control:sync-fix-49919] groups pull request watches without hiding a monitor or confusing %s",
  async (second, references) => {
    const item = backgroundWorkNowItem({
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("thread"),
      tasks: [
        { kind: "monitor", taskId: "pull-request-watch:acme/widgets#2", description: "Watch A" },
        { kind: "monitor", taskId: "build", description: "Build" },
        { kind: "monitor", taskId: `pull-request-watch:${second}`, description: "Watch B" },
      ],
      turnItems: [],
      stopDisabled: false,
      stopping: false,
      onStop: async () => {},
      onOpenThread: vi.fn(),
    });
    await using screen = await render(<span>{item?.description}</span>);
    await expect
      .element(screen.getByText(`Watching pull requests ${references}, Build`, { exact: true }))
      .toBeVisible();
  },
);
