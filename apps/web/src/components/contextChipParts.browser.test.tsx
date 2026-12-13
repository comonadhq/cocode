import { EnvironmentId } from "@cocode/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render } from "../../test/render";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import {
  ComposerContextReferenceChip,
  ComposerContextRecordsContext,
  type ComposerDraftContextRecords,
} from "./composerContextPresentation";
import { ComposerContextActionsContext } from "./composerContextActions";
import { FileChip, ImageChipButton } from "./contextChipParts";

describe("FileChip", () => {
  it("[control:sync-fix-53032] includes the upload failure in a local SVG label", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <FileChip
          name="logo.svg"
          isVideo={false}
          theme="light"
          accessibleLabel="logo.svg"
          suffix="upload failed"
          tooltip="logo.svg"
          onOpen={() => {}}
        />
      </AppAtomRegistryProvider>,
    );
    const button = screen.getByRole("button");
    await expect.element(button).toBeVisible();
    expect(button.element().getAttribute("aria-label")).toBe("logo.svg, upload failed");
  });
  it("[control:sync-fix-53032-remote] falls back to the file chip when a sent SVG's URL cannot be made", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <FileChip
          name="diagram.svg"
          isVideo={false}
          theme="light"
          accessibleLabel="diagram.svg"
          tooltip="diagram.svg"
          onOpen={() => undefined}
        />
      </AppAtomRegistryProvider>,
    );
    await expect.element(screen.getByRole("button", { name: "diagram.svg" })).toBeInTheDocument();
    expect(screen.container.querySelector('[data-icon-token="svg"]')).not.toBeNull();
  });

  it("[control:sync-fix-53121] keeps only the file name in the text and its size in the accessible label", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <FileChip
          name="logo.svg"
          isVideo={false}
          theme="light"
          accessibleLabel="File attachment, logo.svg, 1 KB"
          tooltip={"logo.svg\n1 KB"}
          onOpen={() => {}}
        />
      </AppAtomRegistryProvider>,
    );
    const chip = screen.getByRole("button", { name: "File attachment, logo.svg, 1 KB" });
    await expect.element(chip).toBeVisible();
    expect(chip.element().textContent).toBe("logo.svg");
    expect(screen.container.querySelector("img")).toBeNull();
  });

  it("[control:sync-fix-53121-retry] retries a failed upload when the user clicks the file name", async () => {
    const environmentId = EnvironmentId.make("env");
    const openFile = vi.fn();
    const retryFileUpload = vi.fn();
    const actions = {
      environmentId,
      openFile,
      retryFileUpload,
      expandImage: vi.fn(),
      expandVideo: vi.fn(),
      openMention: vi.fn(),
      openPullRequest: vi.fn(),
    };
    const file = new File(["text"], "notes.txt", { type: "text/plain" });
    const records: ComposerDraftContextRecords = new Map([
      [
        "file_local",
        {
          kind: "file",
          record: {
            id: "local",
            type: "file",
            file,
            name: file.name,
            mimeType: file.type,
            sizeBytes: file.size,
          },
          upload: { status: "failed", environmentId, reason: "Disconnected" },
        },
      ],
    ]);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <ComposerContextActionsContext value={actions}>
          <ComposerContextRecordsContext value={records}>
            <ComposerContextReferenceChip kind="file" contextId="file_local" label={file.name} />
          </ComposerContextRecordsContext>
        </ComposerContextActionsContext>
      </AppAtomRegistryProvider>,
    );
    const button = screen.getByRole("button");
    await button.click();
    expect(retryFileUpload.mock.calls).toEqual([["local"]]);
    expect(openFile).not.toHaveBeenCalled();
    expect(button.element().getAttribute("aria-label")).toBe(
      "Retry upload for notes.txt, upload failed",
    );
  });
});

describe("ImageChipButton", () => {
  it("[control:sync-fix-53713] keeps the upload status in its accessible label", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <ImageChipButton name="photo.png" size="1 KB" suffix="upload failed" onClick={() => {}} />
      </AppAtomRegistryProvider>,
    );
    await expect
      .element(
        screen.getByRole("button", { name: "Image attachment, photo.png, 1 KB, upload failed" }),
      )
      .toBeInTheDocument();
  });
});
