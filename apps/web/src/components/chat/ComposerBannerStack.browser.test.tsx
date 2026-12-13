import { expect, it } from "vite-plus/test";
import "~/index.css";

import { render } from "../../../test/render";
import { ComposerBannerStack } from "./ComposerBannerStack";

it("[control:sync-fix-52883] offers details for hidden text but not an empty description", async () => {
  await using screen = await render(
    <div style={{ width: 320 }}>
      <ComposerBannerStack
        detached
        items={[
          { id: "one", variant: "info", icon: null, title: "Empty", description: <span /> },
          { id: "two", variant: "info", icon: null, title: "Ready", description: "See results" },
        ]}
      />
    </div>,
  );

  await expect.element(screen.getByRole("button", { name: "Show details: Ready" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Show details: Empty" }))
    .not.toBeInTheDocument();
});
