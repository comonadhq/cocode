import { EnvironmentId } from "@cocode/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, type Screen } from "../../../test/render";

const asset = vi.hoisted(() => ({ url: "about:blank" }));

vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: () => ({
    _tag: "Success",
    url: asset.url,
    expiresAt: Date.now() + 60 * 60_000,
  }),
}));
vi.mock(import("~/assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrlRefresh: () => async () => "about:blank",
}));

import { HtmlRenderFrame } from "./HtmlRenderFrame";

describe("HtmlRenderFrame", () => {
  it("reports leaving full screen when it unmounts while expanded", async () => {
    asset.url = "about:blank";
    const onFullscreenChange = vi.fn();
    await using screen = await render(
      <HtmlRenderFrame
        environmentId={EnvironmentId.make("environment")}
        htmlRender={{ attachmentId: "attachment", title: "Report", height: 200 }}
        threadRef={undefined}
        onFullscreenChange={onFullscreenChange}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    await expect.element(screen.getByRole("dialog")).toBeVisible();
    expect(onFullscreenChange).toHaveBeenLastCalledWith(true);

    await screen.unmount();
    expect(onFullscreenChange).toHaveBeenLastCalledWith(false);
  });

  it("[control:retained-html-height] reuses frame height within its environment and width", async () => {
    const notification = {
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height: 1500 },
    };
    const html = `<script>parent.postMessage(${JSON.stringify(notification)}, "*")</script>`;
    asset.url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _page = {
      url: asset.url,
      [Symbol.dispose]() {
        URL.revokeObjectURL(this.url);
      },
    };
    const frame = (environment: string, width: number) => (
      <div style={{ width }}>
        <HtmlRenderFrame
          environmentId={EnvironmentId.make(environment)}
          htmlRender={{ attachmentId: "shared-attachment-id", title: "Measured page", height: 200 }}
          threadRef={undefined}
        />
      </div>
    );
    const height = (screen: Screen) =>
      screen.getByTitle("Measured page").element().parentElement?.style.height;

    {
      await using current = await render(frame("first", 500));
      await vi.waitFor(() => expect(height(current)).toBe("1500px"));
    }
    asset.url = "about:blank";
    {
      await using same = await render(frame("first", 500));
      expect(height(same)).toBe("1500px");
    }
    {
      await using other = await render(frame("second", 500));
      expect(height(other)).toBe("200px");
    }
    await using resized = await render(frame("first", 320));
    expect(height(resized)).toBe("200px");
  });
});
